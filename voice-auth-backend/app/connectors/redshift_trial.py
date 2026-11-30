"""Native Redshift trial via PostgreSQL wire protocol; password auth only."""
from contextlib import closing
from app.connectors.registry import ConnectorSpec, register
from dataclasses import dataclass, field

@dataclass(frozen=True)
class RedshiftTarget:
    host: str
    port: int
    database: str
    username: str
    password: str = field(repr=False)
    encrypt: bool = True
    trust_server_certificate: bool = False
    timeout: int = 10

from app.connectors.sqlserver import validate_sqlserver_host
from app.connectors.relational_trial import _unsupported


def make_target(body):
    return RedshiftTarget(body['server_host'], body.get('server_port', 5439), body['database_name'], body['login_username'], body['password'], body.get('encrypt_transport', True), body.get('trust_server_certificate', False), body.get('connection_timeout_seconds', 10))


def validate_target(t):
    if t.encrypt is not True or t.trust_server_certificate is not False:
        raise ValueError('RELATIONAL_TLS_REQUIRED')
    if any(not isinstance(v, str) or not v.strip() or '\x00' in v for v in (t.database,t.username,t.password)):
        raise ValueError('REDSHIFT_CREDENTIALS_INVALID')
    if type(t.timeout) is not int or not 1 <= t.timeout <= 60 or type(t.port) is not int:
        raise ValueError('SQL_PORT_OR_TIMEOUT_INVALID')
    return validate_sqlserver_host(t.host,t.port,port_policy_env='STUDIO_REDSHIFT_ALLOWED_PORTS',default_ports='5439')


def _connect(t):
    import psycopg
    import certifi
    host, address = validate_target(t)
    conn=psycopg.connect(host=host,hostaddr=address,port=t.port,dbname=t.database,user=t.username,password=t.password,sslmode='verify-full',sslrootcert=certifi.where(),gssencmode='disable',connect_timeout=t.timeout,autocommit=True)
    try:
        with conn.cursor() as c:
            c.execute('SET statement_timeout TO '+str(min(t.timeout,30)*1000))
        return conn
    except BaseException:
        conn.close()
        raise


def test_connection(t):
    try:
        with closing(_connect(t)) as conn, conn.cursor() as c:
            c.execute('SELECT current_database(), version()')
            r=c.fetchone()
            if not r or 'redshift' not in str(r[1]).lower():
                return {'success':False,'code':'REDSHIFT_SERVER_UNVERIFIED'}
            return {'success':True}
    except ValueError:
        raise
    except Exception:
        return {'success':False,'code':'REDSHIFT_CONNECTION_FAILED'}


def install():
    register(ConnectorSpec(kind='redshift',capabilities=frozenset({'test'}),bind_source=_unsupported,make_target=make_target,validate_target=validate_target,test_connection=test_connection,browse=_unsupported,object_exists=_unsupported,preview=_unsupported,filter_values=_unsupported))
