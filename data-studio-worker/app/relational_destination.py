"""Driver-local relational writer. Receives only server-validated private bindings.

Existing base tables, scalar values, explicit mapping and PK-only upserts.
All batches for a run use one transaction. Never create/alter/truncate tables.
"""
from contextlib import closing
import ipaddress
import re
import socket
import ssl


class DestinationError(ValueError):
    pass


def ident(value, kind):
    if not isinstance(value,str) or not re.fullmatch(r'[A-Za-z_][A-Za-z0-9_]{0,62}',value):
        raise DestinationError('BATCH_DESTINATION_IDENTIFIER_INVALID')
    return ('['+value+']' if kind in ('sqlserver','azure_sql') else
            '`'+value+'`' if kind in ('mysql','mariadb') else '"'+value+'"')


def connect(config):
    kind=config['kind']; t=config['target']
    address=str(ipaddress.ip_address(t['address']))
    if kind in ('sqlserver','azure_sql'):
        import pyodbc
        def escape(v): return '{'+v.replace('}','}}')+'}'
        server=f'[{address}]' if ':' in address else address
        cs=('DRIVER={ODBC Driver 18 for SQL Server};SERVER=tcp:'+server+','+str(t['port'])+';'
            +'DATABASE='+escape(t['database'])+';UID='+escape(t['username'])+';PWD='+escape(t['password'])+';'
            +'Encrypt='+('yes' if t['encrypt'] else 'no')+';TrustServerCertificate='+('yes' if t['trust_server_certificate'] else 'no')+';'
            +'ApplicationIntent=ReadWrite;')
        if t['encrypt'] and not t['trust_server_certificate']:
            cs+='HostnameInCertificate='+escape(t['host'])+';'
        conn=pyodbc.connect(cs,timeout=t['timeout'],autocommit=False)
        conn.timeout=min(t['timeout'],60)
        return conn
    if kind=='postgresql':
        import psycopg
        opts={'sslmode':'verify-full','sslrootcert':t.get('tls_ca','system')} if t['encrypt'] else {'sslmode':'disable'}
        if 'tls_ca' in t: opts['gssencmode']='disable'
        return psycopg.connect(host=t.get('tls_name',t['host']),hostaddr=address,port=t['port'],dbname=t['database'],
            user=t['username'],password=t['password'],connect_timeout=t['timeout'],**opts,
            options=f"-c default_transaction_read_only=off -c statement_timeout={min(t['timeout'],60)*1000} -c lock_timeout={min(t['timeout'],30)*1000}")
    if kind not in ('mysql','mariadb') or not t['encrypt'] or t['trust_server_certificate']:
        raise DestinationError('BATCH_DESTINATION_TLS_REQUIRED')
    import pymysql
    import certifi
    from pymysql.constants import CLIENT
    ctx=ssl.create_default_context(cafile=certifi.where());ctx.minimum_version=ssl.TLSVersion.TLSv1_2
    conn=pymysql.connect(host=t['host'],port=t['port'],user=t['username'],password=t['password'],database=t['database'],
        charset='utf8mb4',connect_timeout=t['timeout'],read_timeout=min(t['timeout'],60),write_timeout=min(t['timeout'],60),
        ssl=ctx,autocommit=False,local_infile=False,defer_connect=True)
    sock=socket.create_connection((address,t['port']),timeout=t['timeout'])
    try:
        original=conn._request_authentication
        def require_tls():
            if not conn.server_capabilities & CLIENT.SSL:raise DestinationError('BATCH_DESTINATION_TLS_REQUIRED')
            return original()
        conn._request_authentication=require_tls
        conn.connect(sock=sock)
        if not isinstance(conn._sock,ssl.SSLSocket):raise DestinationError('BATCH_DESTINATION_TLS_REQUIRED')
        return conn
    except BaseException:
        try:conn.close()
        except Exception:pass
        sock.close();raise


def inspect_table(cur, config):
    kind=config['kind']; schema=config['schema']; table=config['table']; sqlserver=kind in ('sqlserver','azure_sql')
    if sqlserver:
        cur.execute('SELECT o.object_id FROM sys.tables o JOIN sys.schemas s ON s.schema_id=o.schema_id WHERE s.name=? AND o.name=? AND o.is_ms_shipped=0',(schema,table))
        row=cur.fetchone()
        if not row:raise DestinationError('BATCH_DESTINATION_TABLE_NOT_FOUND')
        object_id=row[0]
        cur.execute('SELECT name FROM sys.columns WHERE object_id=? AND is_identity=0 AND is_computed=0 AND generated_always_type=0 AND system_type_id<>189',(object_id,))
        columns={r[0] for r in cur.fetchall()}
        cur.execute('SELECT c.name FROM sys.indexes i JOIN sys.index_columns ic ON i.object_id=ic.object_id AND i.index_id=ic.index_id JOIN sys.columns c ON c.object_id=ic.object_id AND c.column_id=ic.column_id WHERE i.object_id=? AND i.is_primary_key=1 AND ic.key_ordinal>0 ORDER BY ic.key_ordinal',(object_id,))
    elif kind=='postgresql':
        cur.execute("SELECT c.oid FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname=%s AND c.relname=%s AND c.relkind IN ('r','p')",(schema,table))
        row=cur.fetchone()
        if not row:raise DestinationError('BATCH_DESTINATION_TABLE_NOT_FOUND')
        oid=row[0]
        cur.execute("SELECT attname FROM pg_catalog.pg_attribute WHERE attrelid=%s AND attnum>0 AND NOT attisdropped AND attgenerated='' AND attidentity<>'a'",(oid,))
        columns={r[0] for r in cur.fetchall()}
        cur.execute('SELECT a.attname FROM pg_catalog.pg_index i CROSS JOIN LATERAL unnest(i.indkey) WITH ORDINALITY k(attnum,ord) JOIN pg_catalog.pg_attribute a ON a.attrelid=i.indrelid AND a.attnum=k.attnum WHERE i.indrelid=%s AND i.indisprimary AND i.indimmediate AND k.ord<=i.indnkeyatts ORDER BY k.ord',(oid,))
    else:
        if schema!=config['target']['database']:raise DestinationError('BATCH_DESTINATION_TABLE_INVALID')
        cur.execute("SELECT ENGINE FROM information_schema.TABLES WHERE TABLE_SCHEMA=%s AND TABLE_NAME=%s AND TABLE_TYPE='BASE TABLE'",(schema,table))
        row=cur.fetchone()
        if not row or str(row[0]).lower()!='innodb':raise DestinationError('BATCH_DESTINATION_TRANSACTIONAL_TABLE_REQUIRED')
        cur.execute("SELECT COLUMN_NAME FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=%s AND TABLE_NAME=%s AND EXTRA NOT LIKE '%%GENERATED%%'",(schema,table))
        columns={r[0] for r in cur.fetchall()}
        cur.execute("SELECT COLUMN_NAME FROM information_schema.KEY_COLUMN_USAGE WHERE TABLE_SCHEMA=%s AND TABLE_NAME=%s AND CONSTRAINT_NAME='PRIMARY' ORDER BY ORDINAL_POSITION",(schema,table))
    pk=[r[0] for r in cur.fetchall()]
    if not set(config['mapping'].values())<=columns:raise DestinationError('BATCH_DESTINATION_MAPPING_INVALID')
    if config['mode']=='upsert' and (not pk or set(pk)!=set(config['key_columns'])):
        raise DestinationError('BATCH_DESTINATION_PRIMARY_KEY_REQUIRED')


def statements(config):
    kind=config['kind']; q=lambda v:ident(v,kind)
    table=q(config['schema'])+'.'+q(config['table'])
    cols=list(config['mapping'].values()); keys=config['key_columns']; nonkeys=[c for c in cols if c not in keys]
    ph='?' if kind in ('sqlserver','azure_sql') else '%s'
    insert=f'INSERT INTO {table} ('+', '.join(map(q,cols))+') VALUES ('+', '.join([ph]*len(cols))+')'
    if config['mode']=='append':return insert,None,None,nonkeys
    if kind=='postgresql':
        clause='ON CONFLICT ('+', '.join(map(q,keys))+') '
        clause+=('DO UPDATE SET '+', '.join(f'{q(c)}=EXCLUDED.{q(c)}' for c in nonkeys)) if nonkeys else 'DO NOTHING'
        return insert+' '+clause,None,None,nonkeys
    where=' AND '.join(f'{q(c)}={ph}' for c in keys)
    # MySQL/MariaDB ON DUPLICATE KEY can modify a different row on a secondary unique index.
    # Explicit primary key locking avoids that and lets secondary collisions fail atomically.
    lock=' WITH (UPDLOCK,HOLDLOCK)' if kind in ('sqlserver','azure_sql') else ''
    tail='' if lock else ' FOR UPDATE'
    select=f'SELECT 1 FROM {table}{lock} WHERE {where}{tail}'
    update=f'UPDATE {table} SET '+', '.join(f'{q(c)}={ph}' for c in nonkeys)+' WHERE '+where if nonkeys else None
    return insert,select,update,nonkeys


def write_rows(conn, config, rows):
    """Rows already projected from a frozen Spark frame; no retries on ambiguous commits."""
    count=0; keys=config['key_columns']; cols=list(config['mapping'].values())
    insert,select,update,nonkeys=statements(config)
    try:
        with closing(conn.cursor()) as cur:
            if config['kind'] in ('sqlserver','azure_sql'):
                cur.execute('SET XACT_ABORT ON; SET TRANSACTION ISOLATION LEVEL SERIALIZABLE;')
            elif config['kind'] in ('mysql','mariadb'):
                cur.execute('SET SESSION TRANSACTION ISOLATION LEVEL REPEATABLE READ')
            inspect_table(cur,config)
            batch=[]
            def flush():
                if not batch:return
                if select:
                    for values in batch:
                        data=dict(zip(cols,values)); k=tuple(data[c] for c in keys)
                        cur.execute(select,k)
                        if cur.fetchone() is None:cur.execute(insert,values)
                        elif update:cur.execute(update,tuple(data[c] for c in nonkeys)+k)
                else:cur.executemany(insert,batch)
                batch.clear()
            for row in rows:
                values=tuple(row)
                if len(values)!=len(cols) or any(values[cols.index(k)] is None for k in keys):
                    raise DestinationError('BATCH_DESTINATION_KEY_INVALID')
                if any(isinstance(v,(dict,list,tuple)) for v in values):raise DestinationError('BATCH_DESTINATION_TYPE_UNSUPPORTED')
                batch.append(values);count+=1
                if len(batch)>=config['batch_size']:flush()
            flush()
        try:conn.commit()
        except Exception:raise DestinationError('BATCH_DESTINATION_COMMIT_UNCERTAIN') from None
        return count
    except BaseException:
        try:conn.rollback()
        except Exception:pass
        raise


def write_frame(config, frame, records_read):
    from pyspark.sql import functions as F
    from pyspark.sql.types import ArrayType,MapType,StructType
    mapping=config['mapping']; source=list(mapping)
    if any(frame.columns.count(c)!=1 or sum(x.casefold()==c.casefold() for x in frame.columns)!=1 for c in source):raise DestinationError('BATCH_DESTINATION_MAPPING_INVALID')
    if any(isinstance(frame.schema[c].dataType,(ArrayType,MapType,StructType)) for c in source):
        raise DestinationError('BATCH_DESTINATION_TYPE_UNSUPPORTED')
    projected=frame.select(*[F.col('`'+c.replace('`','``')+'`').alias(mapping[c]) for c in source])
    if config['mode']=='upsert':
        keys=config['key_columns']; missing=F.col(keys[0]).isNull()
        for key in keys[1:]:missing=missing|F.col(key).isNull()
        if projected.filter(missing).limit(1).count():raise DestinationError('BATCH_DESTINATION_KEY_INVALID')
        count_alias='__ca_duplicate_count'
        while count_alias.casefold() in {k.casefold() for k in keys}:count_alias+='_'
        if projected.groupBy(*keys).agg(F.count(F.lit(1)).alias(count_alias)).filter(F.col(count_alias)>1).limit(1).count():raise DestinationError('BATCH_DESTINATION_DUPLICATE_KEY')
    try:
        connection=connect(config)
    except ImportError:
        raise DestinationError('BATCH_DESTINATION_DRIVER_MISSING') from None
    with closing(connection) as conn:
        count=write_rows(conn,config,projected.toLocalIterator(prefetchPartitions=False))
    return {'records_read':records_read,'records_transformed':count,'records_written':count,
            'records_rejected':0,'records_uncertain':0,'retries':0,'errors':[]}
