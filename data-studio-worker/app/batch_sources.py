"""Trusted source bindings produced by the server; never accepted directly from a browser."""
import ipaddress
import os
import re
import uuid
from pathlib import Path
from pyspark.sql import functions as F
from pyspark.sql.types import StructType,StructField,StringType
from app.batch_graph import BatchError
from app.batch_storage import contained
from app.operation_common import col,schema,fields,text

# Independent of runtime flags: the guarded JDBC source must stay closed until
# database and linked-server execution identity have been reviewed end to end.
QUERY_SECURITY_REVIEW_COMPLETE = False


def postgresql_jdbc_transport(spark, ip, port, encrypt):
    """Pin a local worker's configured certificate name to the validated endpoint."""
    address = '['+str(ip)+']' if ip.version == 6 else str(ip)
    if os.environ.get('STUDIO_SPARK_POSTGRESQL_TLS_ENDPOINT') != f'{ip}:{port}':
        return address, {'sslmode': 'verify-full' if encrypt else 'disable'}
    name = os.environ.get('STUDIO_SPARK_POSTGRESQL_TLS_NAME', '')
    certificate = Path(os.environ.get('STUDIO_SPARK_POSTGRESQL_TLS_CA', ''))
    labels = name.split('.')
    if (len(name) > 253 or any(not re.fullmatch(r'[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?', label)
                              for label in labels)
            or not certificate.is_absolute() or not certificate.is_file()
            or not re.fullmatch(r'local(?:\[\d+\])?', spark.sparkContext.master)):
        raise BatchError('POSTGRESQL_TLS_CONFIGURATION_INVALID')
    try:
        hosts_file = Path(spark._jvm.java.lang.System.getProperty('jdk.net.hosts.file') or '')
        if not hosts_file.is_absolute() or not hosts_file.is_file():
            raise ValueError('Missing JVM hosts file')
        with hosts_file.open(encoding='ascii') as source:
            lines = source.read(4097)
        if len(lines) > 4096:
            raise ValueError('Invalid JVM hosts file')
        entries = [line.partition('#')[0].split() for line in lines.splitlines()]
        configured = {ipaddress.ip_address(entry[0]) for entry in entries
                      if name.lower() in [host.lower() for host in entry[1:]]}
        resolved = {ipaddress.ip_address(entry.getHostAddress())
                    for entry in spark._jvm.java.net.InetAddress.getAllByName(name)}
    except Exception:
        raise BatchError('POSTGRESQL_TLS_ADDRESS_UNVERIFIED') from None
    if configured != {ip} or resolved != {ip}:
        raise BatchError('POSTGRESQL_TLS_ADDRESS_UNVERIFIED')
    return name, {'sslmode': 'verify-full', 'sslrootcert': str(certificate)}


def restricted_rows(frame, policy):
    if not isinstance(policy, dict) or set(policy) != {'column', 'values'}:
        raise BatchError('ROW_ACCESS_INVALID')
    column, values = policy['column'], policy['values']
    if (not isinstance(column, str) or column not in frame.columns
            or not isinstance(frame.schema[column].dataType, StringType)
            or not isinstance(values, list) or len(values) > 1000
            or any(not isinstance(value, str) or not value or len(value) > 256 or '\x00' in value for value in values)):
        raise BatchError('ROW_ACCESS_INVALID')
    if not values:
        return frame.limit(0)
    # Compare exact bytes before staging or transforming any rows. Avoid JDBC
    # predicate pushdown, which can substitute SQL Server collation semantics.
    encoded = [F.lit(bytearray(value.encode('utf-8'))) for value in values]
    return frame.filter(F.encode(col(column), 'UTF-8').isin(*encoded))


def read_sources(spark,definitions,root,staging=None):
    frames={}
    for item in definitions:
        if not isinstance(item,dict) or item.get('id') in frames:raise BatchError('INVALID_SOURCE')
        kind=item.get('kind')
        row_access = 'row_access' in item
        if row_access and kind not in ('sqlserver','postgresql'):
            raise BatchError('ROW_ACCESS_INVALID')
        bounded = 'row_limit' in item
        if bounded and (kind not in ('sqlserver','postgresql') or row_access
                        or type(item['row_limit']) is not int or not 1 <= item['row_limit'] <= 10000):
            raise BatchError('INVALID_BOUNDED_SOURCE')
        limit_field = ' row_limit' if bounded else ''
        policy_field = ' row_access' if row_access else ''
        if kind=='fixed':
            fields(item,'id kind columns rows');schema(item['columns'])
            if not isinstance(item['rows'],list) or len(item['rows'])>50 or any(not isinstance(r,list) or len(r)!=len(item['columns']) or any(v is not None and (not isinstance(v,str) or len(v)>256) for v in r) for r in item['rows']):raise BatchError('INVALID_FIXED_INPUT')
            frame=spark.createDataFrame(item['rows'],StructType([StructField(n,StringType(),True) for n in item['columns']]))
        elif kind=='parquet':
            pinned = 'expected_schema' in item or 'expected_row_count' in item
            fields(item,'id kind path expected_schema expected_row_count' if pinned else 'id kind path')
            if not isinstance(item['path'],str):raise BatchError('INVALID_SOURCE')
            raw_path=Path(root)/item['path']
            path=contained(root,raw_path)
            if pinned:
                if (not re.fullmatch(r'[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/output-[0-5]', item['path'])
                        or raw_path.is_symlink() or raw_path.parent.is_symlink()
                        or type(item['expected_row_count']) is not int or item['expected_row_count'] < 0
                        or not isinstance(item['expected_schema'],dict)):
                    raise BatchError('INVALID_SOURCE')
            if os.getenv('STUDIO_PARQUET_STORAGE', 'local') != 'local':
                from oss_parquet_storage import configured_storage
                if staging is None or not re.fullmatch(r'[0-9a-f-]{36}/output-[0-5]', item['path']):
                    raise BatchError('INVALID_SOURCE')
                run_id, directory = item['path'].split('/')
                store = configured_storage()
                manifest = store.manifest(run_id)
                index = int(directory[-1])
                if manifest is None or index >= len(manifest['outputs']):
                    raise BatchError('SOURCE_NOT_FOUND')
                path = Path(staging) / ('oss-source-' + str(len(frames)))
                store.download_output(manifest, manifest['outputs'][index], path)
            if not path.is_dir():raise BatchError('SOURCE_NOT_FOUND')
            frame=spark.read.parquet(str(path))
            if pinned and (frame.schema.jsonValue() != item['expected_schema'] or frame.count() != item['expected_row_count']):
                raise BatchError('PARQUET_VERSION_MISMATCH')
        elif kind in ('sqlserver','sqlserver_query'):
            query_source = kind == 'sqlserver_query'
            if query_source:
                identity_field = ' identity_mode' if 'identity_mode' in item else ''
                fields(item,'id kind address hostname port database username password encrypt trust_server_certificate timeout connection_id execution_login query'+identity_field)
                if os.getenv('STUDIO_DATASET_QUERY_SQLSERVER_ENABLED','').strip().lower() != 'true':
                    raise BatchError('QUERY_SOURCE_DISABLED')
                # Separate, explicitly local path: the native binder admits
                # only verified base tables in the selected database, and the
                # JDBC guard checks the connected read-only identity before
                # Spark obtains either schema or data connections.
                native_trial = (os.getenv('C1_NATIVE_SQLSERVER_QUERY_TRIAL') == 'YES_LOCAL_ONLY'
                                and item.get('identity_mode') == 'connection')
                if not QUERY_SECURITY_REVIEW_COMPLETE and not native_trial:
                    raise BatchError('QUERY_SOURCE_SECURITY_REVIEW_REQUIRED')
                try:
                    requested = str(uuid.UUID(str(item['connection_id'])))
                    allowed = str(uuid.UUID(os.getenv('STUDIO_DATASET_QUERY_CONNECTION_ID','')))
                except (ValueError,TypeError,AttributeError):
                    raise BatchError('QUERY_SOURCE_CONFIGURATION_INVALID') from None
                login = os.getenv('STUDIO_DATASET_QUERY_EXECUTION_LOGIN','')
                if native_trial and requested != allowed and Path('/run/studio/sql-query-logins.json').is_file():
                    from app.studio_native_query_policy import additional_logins
                    login = additional_logins().get(requested)
                elif requested != allowed:
                    raise BatchError('QUERY_SOURCE_CONFIGURATION_INVALID')
                if not login or item['execution_login'] != login:
                    raise BatchError('QUERY_SOURCE_CONFIGURATION_INVALID')
                if 'identity_mode' in item and (item['identity_mode'] != 'connection' or not isinstance(item['username'], str) or item['username'].casefold() != login.casefold()):
                    raise BatchError('QUERY_SOURCE_CONFIGURATION_INVALID')
                query = text(item['query'],32000,True).strip()
                # Spark wraps dbtable in a derived table. CTE support requires
                # a separately designed prepareQuery path; do not guess it.
                if len(query)<=6 or query[:6].upper() != 'SELECT' or not (query[6].isspace() or query[6]=='('):
                    raise BatchError('QUERY_SOURCE_SELECT_REQUIRED')
                if query.endswith(';'): query=query[:-1].rstrip()
                if not query: raise BatchError('QUERY_SOURCE_SELECT_REQUIRED')
            else:
                fields(item,'id kind address hostname port database schema table username password encrypt trust_server_certificate timeout'+policy_field+limit_field)
            # The server resolves and validates the address through its existing SQL host policy.
            try:
                ip = ipaddress.ip_address(item['address'])
            except (ValueError,TypeError):
                raise BatchError('INVALID_SQL_SOURCE') from None
            if ip.version == 6 and ip.ipv4_mapped:
                raise BatchError('INVALID_SQL_SOURCE')
            if (ip.is_loopback or ip.is_link_local or ip.is_multicast or ip.is_unspecified
                    or ip.is_reserved or ip in ipaddress.ip_network('100.64.0.0/10')
                    or ip in ipaddress.ip_network('198.18.0.0/15')
                    or ip == ipaddress.ip_address('168.63.129.16')):
                raise BatchError('INVALID_SQL_SOURCE')
            if ip.is_private and os.getenv('STUDIO_SQL_ALLOW_PRIVATE','false').lower() != 'true':
                raise BatchError('INVALID_SQL_SOURCE')
            raw_networks = os.getenv('STUDIO_SQL_ALLOWED_NETWORKS','').strip()
            if raw_networks:
                try:
                    networks = [ipaddress.ip_network(x.strip(),strict=True) for x in raw_networks.split(',')]
                except ValueError:
                    raise BatchError('INVALID_SQL_SOURCE') from None
                if not any(ip in network for network in networks if network.version == ip.version):
                    raise BatchError('INVALID_SQL_SOURCE')
            raw_ports = os.getenv('STUDIO_SQL_ALLOWED_PORTS','1433').strip()
            if raw_ports != '*':
                try:
                    ports = {int(x.strip()) for x in raw_ports.split(',')}
                except ValueError:
                    raise BatchError('INVALID_SQL_SOURCE') from None
                if item['port'] not in ports:
                    raise BatchError('INVALID_SQL_SOURCE')
            if type(item['port']) is not int or not 1<=item['port']<=65535 or type(item['timeout']) is not int or not 1<=item['timeout']<=120 or type(item['encrypt']) is not bool or type(item['trust_server_certificate']) is not bool:raise BatchError('INVALID_SQL_SOURCE')
            for key in (('hostname','database','username','password') if query_source else ('hostname','database','schema','table','username','password')):text(item[key],1024 if key=='password' else 255,True)
            if any(c in item['hostname'] for c in ';{}\r\n'):raise BatchError('INVALID_SQL_SOURCE')
            escape=lambda value:'{'+value.replace('}','}}')+'}'
            address='['+item['address']+']' if ':' in item['address'] else item['address']
            url='jdbc:sqlserver://'+address+':'+str(item['port'])+';databaseName='+escape(item['database'])+';encrypt='+str(item['encrypt']).lower()+';trustServerCertificate='+str(item['trust_server_certificate']).lower()+';hostNameInCertificate='+escape(item['hostname'])+';loginTimeout='+str(item['timeout'])
            quote=lambda name:'['+name.replace(']',']]')+']'
            reader=spark.read.format('jdbc').option('url',url).option('user',item['username']).option('password',item['password']).option('fetchsize','10000').option('queryTimeout','300')
            if query_source:
                reader=reader.option('driver','com.coreanalytics.jdbc.GuardedSqlServerDriver').option('coreanalyticsExecutionLogin',login).option('dbtable','('+query+'\n) AS [ca_source]')
                if item.get('identity_mode') == 'connection':
                    reader = reader.option('coreanalyticsIdentityMode', 'connection')
            else:
                table = quote(item['schema'])+'.'+quote(item['table'])
                if bounded:
                    table = f"(SELECT TOP ({item['row_limit']}) * FROM {table}) AS ca_saved_source"
                    reader = reader.option('applicationIntent','ReadOnly')
                reader=reader.option('driver','com.microsoft.sqlserver.jdbc.SQLServerDriver').option('dbtable',table)
            frame=(reader.option('pushDownPredicate','false') if row_access else reader).load()
        elif kind=='postgresql':
            fields(item,'id kind address hostname port database schema table username password encrypt timeout'+policy_field+limit_field)
            try:
                ip=ipaddress.ip_address(item['address'])
            except (ValueError,TypeError):
                raise BatchError('INVALID_POSTGRESQL_SOURCE') from None
            if (ip.version==6 and ip.ipv4_mapped) or ip.is_loopback or ip.is_link_local or ip.is_multicast or ip.is_unspecified or ip.is_reserved or ip in ipaddress.ip_network('100.64.0.0/10') or ip in ipaddress.ip_network('198.18.0.0/15') or ip==ipaddress.ip_address('168.63.129.16'):
                raise BatchError('INVALID_POSTGRESQL_SOURCE')
            if ip.is_private and os.getenv('STUDIO_SQL_ALLOW_PRIVATE','false').lower()!='true':
                raise BatchError('INVALID_POSTGRESQL_SOURCE')
            raw_networks=os.getenv('STUDIO_SQL_ALLOWED_NETWORKS','').strip()
            if raw_networks:
                try: networks=[ipaddress.ip_network(x.strip(),strict=True) for x in raw_networks.split(',')]
                except ValueError: raise BatchError('INVALID_POSTGRESQL_SOURCE') from None
                if not any(ip in network for network in networks if network.version==ip.version):
                    raise BatchError('INVALID_POSTGRESQL_SOURCE')
            # Validate types before checking allowlisted ports. Reject booleans (bool is an int subclass).
            if (type(item['port']) is not int or not 1 <= item['port'] <= 65535
                    or type(item['timeout']) is not int or not 1 <= item['timeout'] <= 60
                    or type(item['encrypt']) is not bool):
                raise BatchError('INVALID_POSTGRESQL_SOURCE')
            raw_ports=os.getenv('STUDIO_POSTGRESQL_ALLOWED_PORTS','5432').strip()
            if raw_ports!='*':
                try:
                    tokens=[part.strip() for part in raw_ports.split(',')]
                    if not tokens or any(not token.isdecimal() for token in tokens):
                        raise ValueError('invalid allowlist')
                    ports={int(token) for token in tokens}
                    if any(not 1 <= port <= 65535 for port in ports):
                        raise ValueError('invalid allowlist')
                except ValueError:
                    raise BatchError('INVALID_POSTGRESQL_SOURCE') from None
                if item['port'] not in ports:
                    raise BatchError('INVALID_POSTGRESQL_SOURCE')
            for key in ('hostname','database','schema','table','username','password'):
                text(item[key],1024 if key=='password' else 255,True)
            if any(c in item['hostname'] for c in ';{}\r\n') or any(c in item['database'] for c in ';?&\r\n'):
                raise BatchError('INVALID_POSTGRESQL_SOURCE')
            address, transport = postgresql_jdbc_transport(spark, ip, item['port'], item['encrypt'])
            url='jdbc:postgresql://'+address+':'+str(item['port'])+'/'+item['database']
            quote=lambda name:'"'+name.replace('"','""')+'"'
            table = quote(item['schema'])+'.'+quote(item['table'])
            if bounded:
                table = f"(SELECT * FROM {table} LIMIT {item['row_limit']}) AS ca_saved_source"
            props={'url':url,'dbtable':table,
                   'driver':'org.postgresql.Driver','user':item['username'],
                   'password':item['password'],'fetchsize':'10000',
                   'queryTimeout':'300','connectTimeout':str(item['timeout']),
                   'socketTimeout':'300','readOnly':'true',**transport}
            if bounded:
                props['options'] = '-c default_transaction_read_only=on'
            reader=spark.read.format('jdbc')
            for key,value in props.items():reader=reader.option(key,value)
            frame=(reader.option('pushDownPredicate','false') if row_access else reader).load()
        else:raise BatchError('UNRESOLVED_SOURCE','Dataset ID harus diotorisasi dan diikat ke sumber oleh server sebelum worker dijalankan.')
        schema(frame.columns)
        frames[item['id']]=restricted_rows(frame,item['row_access']) if row_access else frame
    return frames
