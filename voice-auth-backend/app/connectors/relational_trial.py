"""Native-only Azure SQL, MySQL and MariaDB connection adapters.
No pipeline binding or row-policy support in this release.
"""
from contextlib import closing
from dataclasses import dataclass, field
import socket
import ssl
from app.connectors.registry import ConnectorSpec, register
from app.connectors import sqlserver as sql
from app.connectors.sqlserver_adapter import make_target as make_sql_target

KINDS = frozenset({'azure_sql', 'mysql', 'mariadb'})


def _require_tls(target):
    if target.encrypt is not True or target.trust_server_certificate is not False:
        raise ValueError('RELATIONAL_TLS_REQUIRED')


def azure_validate(target):
    _require_tls(target)
    if not isinstance(target.host, str) or not target.host.lower().endswith('.database.windows.net'):
        raise ValueError('AZURE_SQL_HOST_INVALID')
    return sql.validate_target(target)


def azure_target(body):
    target = make_sql_target(body)
    _require_tls(target)
    return target


def azure_test(target):
    azure_validate(target)
    return sql.test_sqlserver_connection(target)


def azure_browse(target, query='', offset=0, limit=50):
    azure_validate(target)
    return sql.list_sqlserver_objects(target, query, offset, limit)


def azure_exists(target, source):
    azure_validate(target)
    return sql.sqlserver_object_exists(target, source)


def azure_preview(target, source, page=1, filters=None, sort=None, *, row_access=None):
    azure_validate(target)
    if filters or sort or row_access is not None:
        raise ValueError('RELATIONAL_FILTER_OR_POLICY_UNSUPPORTED')
    if type(page) is not int or not 1 <= page <= 2000:
        raise ValueError('DATASET_PAGE_INVALID')
    return sql.preview_sqlserver_object(target, source, page)


@dataclass(frozen=True)
class MySQLTarget:
    kind: str
    host: str
    port: int
    database: str
    username: str
    password: str = field(repr=False)
    encrypt: bool = True
    trust_server_certificate: bool = False
    timeout: int = 10


def mysql_target(body, kind):
    return MySQLTarget(kind, body['server_host'], body.get('server_port', 3306),
                       body['database_name'], body['login_username'], body['password'],
                       body.get('encrypt_transport', True), body.get('trust_server_certificate', False),
                       body.get('connection_timeout_seconds', 10))


def mysql_validate(target):
    _require_tls(target)
    if target.kind not in ('mysql', 'mariadb'):
        raise ValueError('CONNECTOR_UNSUPPORTED')
    if any(not isinstance(v, str) or not v.strip() or '\x00' in v for v in (target.database, target.username, target.password)):
        raise ValueError('RELATIONAL_CREDENTIALS_INVALID')
    if type(target.port) is not int or type(target.timeout) is not int or not 1 <= target.timeout <= 60:
        raise ValueError('SQL_PORT_OR_TIMEOUT_INVALID')
    return sql.validate_sqlserver_host(target.host, target.port,
        port_policy_env='STUDIO_' + target.kind.upper() + '_ALLOWED_PORTS', default_ports='3306')


def _connect(target):
    try:
        import pymysql
        import certifi
    except ImportError:
        raise ValueError('RELATIONAL_DRIVER_NOT_INSTALLED') from None
    host, address = mysql_validate(target)
    # Pass a connected numeric-IP socket: no second DNS lookup. Keep original
    # hostname on the driver for SNI and certificate identity checks.
    context = ssl.create_default_context(cafile=certifi.where())
    context.minimum_version = ssl.TLSVersion.TLSv1_2
    conn = pymysql.connect(host=host, port=target.port, user=target.username,
        password=target.password, database=target.database, charset='utf8mb4',
        connect_timeout=target.timeout, read_timeout=min(target.timeout, 30),
        write_timeout=min(target.timeout, 30), ssl=context, autocommit=False,
        local_infile=False, defer_connect=True)
    sock = socket.create_connection((address, target.port), timeout=target.timeout)
    try:
        # PyMySQL must not fall back to cleartext if the server omits TLS support.
        # Enforce CLIENT.SSL before authentication using its handshake hook.
        from pymysql.constants import CLIENT
        original = conn._request_authentication
        def require_tls():
            if not conn.server_capabilities & CLIENT.SSL:
                raise ValueError('RELATIONAL_TLS_REQUIRED')
            return original()
        conn._request_authentication = require_tls
        conn.connect(sock=sock)
        if not isinstance(conn._sock, ssl.SSLSocket):
            raise ValueError('RELATIONAL_TLS_REQUIRED')
        with conn.cursor() as cur:
            cur.execute('SET SESSION TRANSACTION READ ONLY')
        return conn
    except BaseException:
        try:
            conn.close()
        except Exception:
            pass
        sock.close()
        raise


def mysql_test(target):
    try:
        with closing(_connect(target)) as conn, conn.cursor() as cur:
            cur.execute('SELECT DATABASE(), VERSION()')
            row = cur.fetchone()
            return {'success': True, 'database': str(row[0]), 'server_version': str(row[1])[:256]}
    except ValueError:
        raise
    except Exception:
        return {'success': False, 'code': 'RELATIONAL_CONNECTION_FAILED'}


def _source(target, source):
    if not isinstance(source, dict) or source.get('schema') != target.database or source.get('type') not in ('BASE TABLE', 'VIEW') or not isinstance(source.get('name'), str) or not source['name'] or len(source['name']) > 64 or '\x00' in source['name']:
        raise ValueError('DATASET_SOURCE_INVALID')
    return source


def _identifier(value):
    return '`' + value.replace('`', '``') + '`'


def mysql_browse(target, query='', offset=0, limit=50):
    if not isinstance(query, str) or len(query) > 128 or type(offset) is not int or not 0 <= offset <= 100000 or type(limit) is not int or not 1 <= limit <= 100:
        raise ValueError('DATASET_SEARCH_INVALID')
    with closing(_connect(target)) as conn, conn.cursor() as cur:
        cur.execute("SELECT TABLE_SCHEMA,TABLE_NAME,TABLE_TYPE FROM information_schema.TABLES WHERE TABLE_SCHEMA=%s AND TABLE_TYPE IN ('BASE TABLE','VIEW') AND LOCATE(LOWER(%s),LOWER(CONCAT(TABLE_SCHEMA,'.',TABLE_NAME)))>0 ORDER BY TABLE_NAME LIMIT %s OFFSET %s", (target.database, query, limit+1, offset))
        rows = cur.fetchall()
        return {'items': [{'schema':r[0], 'name':r[1], 'type':r[2]} for r in rows[:limit]], 'has_more':len(rows)>limit, 'offset':offset}


_SCALAR = frozenset('tinyint smallint mediumint int bigint decimal numeric float double real bit char varchar tinytext text mediumtext longtext date datetime timestamp time year enum set'.split()) - {'bit'}


def _metadata(cur, target, source):
    _source(target, source)
    cur.execute('SELECT TABLE_TYPE FROM information_schema.TABLES WHERE TABLE_SCHEMA=%s AND TABLE_NAME=%s AND TABLE_TYPE=%s', (target.database, source['name'], source['type']))
    if not cur.fetchone():
        raise ValueError('DATASET_SOURCE_INVALID')
    cur.execute('SELECT COLUMN_NAME, DATA_TYPE FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=%s AND TABLE_NAME=%s ORDER BY ORDINAL_POSITION LIMIT 513', (target.database, source['name']))
    rows = cur.fetchall()
    if len(rows)>512:
        raise ValueError('DATASET_TOO_MANY_COLUMNS')
    columns = [{'name':r[0], 'type':r[1]} for r in rows]
    return columns, [c for c in columns if c['type'].lower() in _SCALAR][:30]


def mysql_exists(target, source):
    with closing(_connect(target)) as conn, conn.cursor() as cur:
        try:
            _metadata(cur, target, source)
            return True
        except ValueError as exc:
            if str(exc)=='DATASET_SOURCE_INVALID':
                return False
            raise


def mysql_preview(target, source, page=1, filters=None, sort=None, *, row_access=None):
    if type(page) is not int or not 1 <= page <= 2000:
        raise ValueError('DATASET_PAGE_INVALID')
    if filters or sort or row_access is not None:
        raise ValueError('RELATIONAL_FILTER_OR_POLICY_UNSUPPORTED')
    with closing(_connect(target)) as conn, conn.cursor() as cur:
        columns, supported = _metadata(cur, target, source)
        rows = []
        if supported:
            projection = ', '.join('LEFT(CAST(' + _identifier(c['name']) + ' AS CHAR), 256)' for c in supported)
            cur.execute('SELECT ' + projection + ' FROM ' + _identifier(target.database) + '.' + _identifier(source['name']) + ' LIMIT %s OFFSET %s', (51, (page-1)*50))
            rows = cur.fetchall()
        return {'columns':columns, 'preview_columns':supported, 'rows':[list(r) for r in rows[:50]], 'has_more':len(rows)>50, 'omitted_columns':len(columns)-len(supported), 'page':page, 'stable_order':False}


def _unsupported(*args, **kwargs):
    raise ValueError('RELATIONAL_PIPELINE_NOT_SUPPORTED')


def install():
    caps = frozenset({'test', 'browse', 'preview'})
    register(ConnectorSpec(kind='azure_sql', capabilities=caps, bind_source=_unsupported,
        make_target=azure_target, validate_target=azure_validate, test_connection=azure_test,
        browse=azure_browse, object_exists=azure_exists, preview=azure_preview, filter_values=_unsupported))
    for kind in ('mysql','mariadb'):
        register(ConnectorSpec(kind=kind, capabilities=caps, bind_source=_unsupported,
            make_target=lambda body, kind=kind: mysql_target(body, kind), validate_target=mysql_validate,
            test_connection=mysql_test, browse=mysql_browse, object_exists=mysql_exists, preview=mysql_preview,
            filter_values=_unsupported))
