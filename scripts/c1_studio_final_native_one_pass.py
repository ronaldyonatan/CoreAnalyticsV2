#!/usr/bin/env python3
"""C1 native Data Studio isolated read-only pilot, single guarded Mac runner.

Does NOT cut over BEAM or enable Data Studio writes. --apply is idempotent.
Run: python scripts/c1_studio_final_native_one_pass.py --apply --local
"""
from __future__ import annotations
import argparse
import datetime as dt
import getpass
import hashlib
import hmac
import json
import os
from pathlib import Path
import secrets
import signal
import socket
import stat
import subprocess
import tempfile
import sys
import time
import urllib.error
import urllib.request
import uuid

ROOT = Path(__file__).resolve().parents[1]
BACKEND = ROOT/'voice-auth-backend'
FRONTEND = ROOT/'voice-dashboard'
SQL_FILE = BACKEND/'migrations/037_c1_native_shadow_preview.sql'
KEY_DIR = Path.home()/'CoreAnalyticsV2-private-backups'/'c1-studio-native-preview'
KEY_FILE = KEY_DIR/'preview_hmac_key'
CONNECTION_VAULT_KEY_FILE = KEY_DIR/'native_connection_vault_key'
PYTHON = BACKEND/'.venv-local-full/bin/python'
DBNAME = 'coreanalytics'
PGHOST = '127.0.0.1'
PGPORT = 5433
APP_ROLE = 'coreanalytics_app'
TYPES = {'CONNECTION':8,'DATASET':13,'PIPELINE':8,'CHART':3,'SCHEDULE':7,'DASHBOARD':2}
CONSENT = 'INSTALL READ ONLY C1 NATIVE PREVIEW MAIN'

class Blocked(RuntimeError): pass

def say(message): print(message,flush=True)
def halt(code): raise Blocked(code)

def guarded_path():
    if ROOT.name != 'CoreAnalyticsV2' or not BACKEND.is_dir() or not FRONTEND.is_dir():
        halt('BLOCKED_WRONG_WORKSPACE')
    if not PYTHON.is_file() or not SQL_FILE.is_file():halt('BLOCKED_MISSING_LOCAL_FILES')
    for name in ('server.py','app/services/identity_pg_connection.py',
                 'app/services/studio_object_access.py','tests/run_c1_local_main_native_guarded.py',
                 'app/routes/c1_studio_native_preview_api.py'):
        if not (BACKEND/name).is_file():halt('BLOCKED_BACKEND_SOURCE_MISSING')
    for token in ('studio_connections_bp','studio_datasets_bp','studio_pipelines_bp',
                  'studio_scheduler_bp','studio_charts_bp','studio_dashboard_designer_bp'):
        if token not in (BACKEND/'server.py').read_text(encoding='utf-8'):
            halt('BLOCKED_SERVER_ROUTE_SIGNATURE_CHANGED')
    if sys.platform != 'darwin':halt('BLOCKED_MAC_LOCAL_ONLY')

def connect(user,password,readonly=True):
    import psycopg
    from psycopg.rows import dict_row
    opts='-c statement_timeout=20000 -c lock_timeout=5000'
    if readonly: opts += ' -c default_transaction_read_only=on'
    return psycopg.connect(host=PGHOST,port=PGPORT,dbname=DBNAME,user=user,
                           password=password,connect_timeout=6,row_factory=dict_row,
                           options=opts,application_name='c1_native_preview_one_pass')

def scalar(conn,sql,params=None):
    result=conn.execute(sql,params).fetchone() if params is not None else conn.execute(sql).fetchone()
    return next(iter(result.values()))

def keydir():
    KEY_DIR.mkdir(parents=True,exist_ok=True,mode=0o700)
    os.chmod(KEY_DIR,0o700)

def key_read(path=KEY_FILE):
    if path.is_symlink():halt('BLOCKED_SECRET_SYMLINK')
    if not path.is_file():return None
    fstat=path.stat()
    if not stat.S_ISREG(fstat.st_mode) or (fstat.st_mode & 0o077):halt('BLOCKED_SECRET_FILE_PERMISSIONS')
    raw=path.read_bytes().strip()
    if len(raw)!=64:halt('BLOCKED_SECRET_FILE_INVALID')
    try:key=bytes.fromhex(raw.decode('ascii'))
    except (ValueError,UnicodeDecodeError):halt('BLOCKED_SECRET_FILE_INVALID')
    if len(key)!=32:halt('BLOCKED_SECRET_FILE_INVALID')
    return key

def key_write(key, path=KEY_FILE):
    keydir()
    with path.open('xb') as out:
        os.fchmod(out.fileno(),0o600)
        out.write(key.hex().encode('ascii')+b'\n')

def current_hash():
    return hashlib.sha256(SQL_FILE.read_bytes()).hexdigest()

def check_main(conn):
    if scalar(conn,'SELECT current_database()')!=DBNAME:halt('BLOCKED_WRONG_DB')
    if scalar(conn,'SELECT current_user')!='postgres':halt('BLOCKED_EXPECT_POSTGRES_FOR_ADMIN_PREFLIGHT')
    tables={r['tablename'] for r in conn.execute("SELECT tablename FROM pg_tables WHERE schemaname='ca_studio'")}
    expected={'migration_control','object_catalog','object_owner','object_share','object_admin_group',
              'connection_metadata','connection_vault','object_document','job_run','scheduler_state',
              'row_access_policy','import_checkpoint','change_audit'}
    if tables!=expected:halt('BLOCKED_FOUNDATION_SCHEMA_CHANGED')
    if scalar(conn,"SELECT status FROM ca_studio.migration_control WHERE component='c1_studio_native'")!='PREPARED':
        halt('BLOCKED_FOUNDATION_NOT_PREPARED')
    for kind,n in TYPES.items():
        if scalar(conn,'SELECT count(*) FROM ca_studio.object_catalog WHERE object_type=%s',(kind,))!=n:
            halt('BLOCKED_CATALOG_COUNT_DRIFT_'+kind)
        if scalar(conn,'SELECT count(*) FROM ca_studio.object_owner WHERE object_type=%s',(kind,))!=n:
            halt('BLOCKED_OWNER_COUNT_DRIFT_'+kind)
        if kind!='CONNECTION' and scalar(conn,'SELECT count(*) FROM ca_studio.object_document WHERE object_type=%s',(kind,))!=n:
            halt('BLOCKED_DOCUMENT_COUNT_DRIFT_'+kind)
    for table in ('object_catalog','object_owner','object_share','object_document','connection_vault','connection_metadata'):
        for privilege in ('SELECT','INSERT','UPDATE','DELETE'):
            if scalar(conn,"SELECT has_table_privilege('coreanalytics_app',%s,%s)",(f'ca_studio.{table}',privilege)):
                halt('BLOCKED_APP_ROLE_BROAD_STUDIO_GRANT')
    if scalar(conn,'SELECT count(*) FROM ca_studio.connection_vault')!=0:
        halt('BLOCKED_CONNECTION_VAULT_NOT_EMPTY')
    if scalar(conn,'SELECT count(*) FROM ca_studio.object_share')!=3:
        halt('BLOCKED_SHARING_COUNTS_DRIFT')
    if scalar(conn,'SELECT count(*) FROM ca_studio.object_admin_group')!=1:
        halt('BLOCKED_ADMIN_GROUP_MAPPING_NOT_VERIFIED')
    # Preserve the distinction between actual definitions and list-only snapshots.
    for kind,state in [('DATASET','CATALOG_SNAPSHOT_NOT_FULL_DEFINITION'),
                       ('SCHEDULE','LIST_SNAPSHOT_EXECUTION_DISABLED'),
                       ('PIPELINE','CURRENT_DEFINITION_NOT_HISTORY'),
                       ('CHART','CURRENT_DEFINITION_NOT_HISTORY'),
                       ('DASHBOARD','CURRENT_DEFINITION_NOT_HISTORY')]:
        count=scalar(conn,"""SELECT count(*) FROM ca_studio.object_document
            WHERE object_type=%s AND document->>'definition_state'=%s""",(kind,state))
        if count!=TYPES[kind]:halt('BLOCKED_DOCUMENT_PROVENANCE_CHANGED_'+kind)
    if scalar(conn,'SELECT count(*) FROM ca_studio.job_run')!=0 or scalar(conn,'SELECT count(*) FROM ca_studio.scheduler_state')!=0:
        halt('BLOCKED_RUNTIME_STATE_UNEXPECTED')
    if scalar(conn,'SELECT count(*) FROM ca_studio.row_access_policy')!=0:
        halt('BLOCKED_ROW_POLICY_STATE_UNEXPECTED')
    users=scalar(conn,'SELECT count(*) FROM ca_identity.user_account')
    if users<11:halt('BLOCKED_MAIN_IDENTITY_USER_COUNT_CHANGED')
    actor=conn.execute("""SELECT user_id::text AS id FROM ca_identity.user_account
        WHERE lower(username)='ronald' AND is_active AND NOT is_locked""").fetchall()
    if len(actor)!=1:halt('BLOCKED_ADMIN_ACTOR_INVALID')
    is_admin=scalar(conn,"""SELECT EXISTS(SELECT 1 FROM ca_identity.user_group_member m
        JOIN ca_identity.user_group g ON g.group_id=m.group_id AND g.is_active
        JOIN ca_studio.object_admin_group a ON a.group_id=g.group_id
        WHERE m.user_id=%s::uuid)""",(actor[0]['id'],))
    if not is_admin:halt('BLOCKED_NATIVE_ADMIN_MAPPING_NOT_READY')
    say('PASS_C1_NATIVE_MAIN_SHADOW_PREFLIGHT: objects=41 documents=33 sharing=3 vault=0')
    return actor[0]['id']

def check_existing(pg,key):
    found=scalar(pg,"SELECT EXISTS(SELECT 1 FROM pg_namespace WHERE nspname='ca_studio_preview')")
    if not found:
        if key is not None:halt('BLOCKED_LOCAL_KEY_WITHOUT_DB_INSTALL')
        if scalar(pg,"SELECT to_regprocedure('ca_studio.c1_native_preview_read(uuid,text,uuid,bigint,uuid,text)') IS NOT NULL"):
            halt('BLOCKED_UNEXPECTED_NATIVE_FUNCTION')
        return False
    tables={r['tablename'] for r in pg.execute("SELECT tablename FROM pg_tables WHERE schemaname='ca_studio_preview'")}
    if tables!={'signing_secret','install_meta'}:halt('BLOCKED_EXISTING_PREVIEW_SCHEMA_DIFFERENT')
    meta=pg.execute('SELECT package_sha256 FROM ca_studio_preview.install_meta WHERE singleton=1').fetchall()
    if len(meta)!=1 or meta[0]['package_sha256'].strip()!=current_hash():
        halt('BLOCKED_NATIVE_PREVIEW_VERSION_MISMATCH')
    rows=pg.execute('SELECT secret FROM ca_studio_preview.signing_secret WHERE singleton=1').fetchall()
    if len(rows)!=1:halt('BLOCKED_NATIVE_PREVIEW_SECRET_MISSING')
    actual=bytes(rows[0]['secret'])
    if key is None:
        # Restore only after explicit consent; avoid silently printing/storing privileged secret.
        halt('BLOCKED_PRIVATE_PREVIEW_KEY_MISSING')
    if not hmac.compare_digest(key,actual):halt('BLOCKED_PRIVATE_PREVIEW_KEY_MISMATCH')
    if not scalar(pg,"SELECT has_function_privilege('coreanalytics_app','ca_studio.c1_native_preview_read(uuid,text,uuid,bigint,uuid,text)','EXECUTE')"):
        halt('BLOCKED_NATIVE_FUNCTION_GRANT_MISSING')
    if not scalar(pg,"SELECT has_schema_privilege('coreanalytics_app','ca_studio','USAGE')"):
        halt('BLOCKED_NATIVE_CA_STUDIO_SCHEMA_USAGE_MISSING')
    say('PASS_C1_NATIVE_PREVIEW_ALREADY_INSTALLED: idempotent; no DDL needed')
    return True

def port_free(port):
    with socket.socket(socket.AF_INET,socket.SOCK_STREAM) as s:
        s.settimeout(.5)
        return s.connect_ex(('127.0.0.1',port))!=0

def backup(pgpassword):
    keydir()
    path=KEY_DIR/('coreanalytics_before_native_preview_'+dt.datetime.now(dt.timezone.utc).strftime('%Y%m%dT%H%M%SZ')+'_'+secrets.token_hex(4)+'.dump')
    if subprocess.run(['docker','inspect','postgres-db'],stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL).returncode:
        halt('BLOCKED_DOCKER_POSTGRES_DB_NOT_FOUND')
    pgcmd=('IFS= read -r PGPASSWORD; export PGPASSWORD; '
           'exec pg_dump -h 127.0.0.1 -p 5432 -U postgres -d coreanalytics --format=custom')
    try:
        with path.open('xb') as output:
            os.fchmod(output.fileno(),0o600)
            done=subprocess.run(['docker','exec','-i','postgres-db','sh','-c',pgcmd],
                input=(pgpassword+'\n').encode(),stdout=output,stderr=subprocess.PIPE,
                timeout=1500,check=False)
        if done.returncode or path.stat().st_size<128:
            halt('BLOCKED_MAIN_BACKUP_FAILED')
        with path.open('rb') as source:
            if source.read(5)!=b'PGDMP':halt('BLOCKED_MAIN_BACKUP_FORMAT')
        with path.open('rb') as source:
            verify=subprocess.run(['docker','exec','-i','postgres-db','pg_restore','-l'],
                                  stdin=source,stdout=subprocess.DEVNULL,stderr=subprocess.PIPE,
                                  timeout=90,check=False)
        if verify.returncode:halt('BLOCKED_MAIN_BACKUP_CATALOG_INVALID')
        say('PASS_C1_NATIVE_MAIN_VERIFIED_BACKUP: '+str(path))
        say('Backup remains private. Do not upload the dump or signing key.')
        return path
    except (OSError,subprocess.TimeoutExpired,Blocked):
        path.unlink(missing_ok=True)
        halt('BLOCKED_MAIN_BACKUP_UNAVAILABLE')

def install(pg,secret):
    # Called on a read-write admin connection ONLY after verified backup + consent.
    sql=SQL_FILE.read_text(encoding='utf-8')
    try:
        with pg.transaction():
            pg.execute(sql)
            if not scalar(pg,"SELECT to_regprocedure('public.hmac(bytea,bytea,text)') IS NOT NULL"):
                halt('BLOCKED_PGCRYPTO_HMAC_NOT_IN_PUBLIC_SCHEMA')
            pg.execute('INSERT INTO ca_studio_preview.signing_secret(singleton,secret) VALUES (1,%s)',(secret,))
            pg.execute('INSERT INTO ca_studio_preview.install_meta(singleton,package_sha256) VALUES (1,%s)',
                       (current_hash(),))
            if scalar(pg,"SELECT has_table_privilege('coreanalytics_app','ca_studio_preview.signing_secret','SELECT')"):
                halt('BLOCKED_SECRET_ACCESS_GRANT_UNSAFE')
    except Blocked:raise
    except Exception:
        halt('BLOCKED_NATIVE_PREVIEW_DDL_ROLLED_BACK')
    say('PASS_C1_NATIVE_PREVIEW_INSTALLED_READ_ONLY')

def sign(key,actor,kind,oid='*',epoch=None,nonce=None):
    epoch=int(time.time()) if epoch is None else epoch
    nonce=str(uuid.uuid4()) if nonce is None else nonce
    payload=f'{actor}|{kind}|{oid}|{epoch}|{nonce}'.encode('utf-8')
    return epoch,nonce,hmac.new(key,payload,hashlib.sha256).hexdigest()

def app_acl_table(conn, schema, relation, privilege):
    """Check a protected relation's ACL without resolving a regclass in its hidden namespace.

    Importantly: app role has NO USAGE on ca_studio_preview and must keep it so.
    pg_catalog is public to inspect relation OIDs but cannot expose table contents.
    """
    row = conn.execute("""SELECT c.oid AS relation_oid,
        has_table_privilege(current_user, c.oid, %s) AS allowed
        FROM pg_catalog.pg_class c
        JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = %s AND c.relname = %s AND c.relkind IN ('r','p')""",
        (privilege, schema, relation)).fetchone()
    if row is None:
        halt('BLOCKED_NATIVE_PREVIEW_ACL_OBJECT_NOT_FOUND')
    return bool(row['allowed'])


def app_acl_schema(conn, schema, privilege):
    """Resolve schema OID from pg_catalog, not via an ACL-protected name path."""
    row = conn.execute("""SELECT has_schema_privilege(current_user, n.oid, %s) AS allowed
        FROM pg_catalog.pg_namespace n WHERE n.nspname = %s""",
        (privilege, schema)).fetchone()
    if row is None:
        halt('BLOCKED_NATIVE_PREVIEW_ACL_SCHEMA_NOT_FOUND')
    return bool(row['allowed'])


def app_stage(stage, call):
    """Give a useful safe stage code without leaking SQL, hostnames or credentials."""
    try:
        return call()
    except Blocked:
        raise
    except Exception as exc:
        sqlstate = getattr(exc, 'sqlstate', '')
        if sqlstate == '42501':
            halt('BLOCKED_C1_NATIVE_PRIVILEGE_'+stage+'_SQLSTATE_42501')
        if isinstance(sqlstate, str) and len(sqlstate) == 5 and sqlstate.isalnum():
            halt('BLOCKED_C1_NATIVE_SQL_'+stage+'_SQLSTATE_'+sqlstate)
        halt('BLOCKED_C1_NATIVE_SQL_'+stage+'_'+type(exc).__name__)


def app_checks(app,actor,key, *, expected_counts=None):
    if scalar(app,'SELECT current_user')!=APP_ROLE:
        halt('BLOCKED_APP_ROLE_MISMATCH')
    if scalar(app,'SELECT current_database()')!=DBNAME:
        halt('BLOCKED_APP_DB_MISMATCH')

    # Do NOT check ca_studio_preview.signing_secret using the unprivileged
    # role's name-based regclass resolution. That can raise SQLSTATE 42501
    # for a schema which MUST intentionally remain hidden from the role.
    if app_stage('SECRET_TABLE_ACL', lambda: app_acl_table(
            app,'ca_studio_preview','signing_secret','SELECT')):
        halt('BLOCKED_APP_SECRET_TABLE_VISIBLE')
    if app_stage('VAULT_TABLE_ACL', lambda: app_acl_table(
            app,'ca_studio','connection_vault','SELECT')):
        halt('BLOCKED_APP_VAULT_VISIBLE')
    if app_stage('SECRET_SCHEMA_ACL', lambda: app_acl_schema(
            app,'ca_studio_preview','USAGE')):
        halt('BLOCKED_APP_SECRET_SCHEMA_VISIBLE')
    if not app_stage('STUDIO_FUNCTION_SCHEMA_USAGE', lambda: app_acl_schema(
            app,'ca_studio','USAGE')):
        halt('BLOCKED_APP_STUDIO_FUNCTION_SCHEMA_USAGE_MISSING')
    say('PASS_C1_NATIVE_APP_ACL_OID_CHECKS: secret/vault inaccessible')

    sql="""SELECT ca_studio.c1_native_preview_read(
        %s::uuid,%s::text,NULL::uuid,%s::bigint,%s::uuid,%s::text) AS result"""
    total=0
    for kind,count in (expected_counts or TYPES).items():
        epoch,nonce,sig=sign(key,actor,kind)
        response=app_stage('SIGNED_READ_'+kind,
            lambda k=kind,e=epoch,n=nonce,s=sig:
                app.execute(sql,(actor,k,e,n,s)).fetchone()['result'])
        if not isinstance(response, dict) or not response.get('success') or len(response.get('data',[]))!=count:
            halt('BLOCKED_NATIVE_PREVIEW_ADMIN_PARITY_'+kind)
        if any(row.get('executable') is not False or row.get('preview_only') is not True
               for row in response['data']):
            halt('BLOCKED_NATIVE_PREVIEW_INCORRECT_EXECUTION_FLAG')
        total+=len(response['data'])
    epoch,nonce,sig=sign(key,actor,'CONNECTION')
    response=app_stage('BAD_SIGNATURE',
        lambda: app.execute(sql,(actor,'CONNECTION',epoch,nonce,'0'*64)).fetchone()['result'])
    if response.get('success') is not False:
        halt('BLOCKED_INVALID_SIGNATURE_ACCEPTED')
    other=str(uuid.uuid4());epoch,nonce,sig=sign(key,other,'CONNECTION')
    response=app_stage('UNKNOWN_ACTOR',
        lambda: app.execute(sql,(other,'CONNECTION',epoch,nonce,sig)).fetchone()['result'])
    if response.get('success') is not False:
        halt('BLOCKED_INACTIVE_ACTOR_ACCEPTED')
    say('PASS_C1_NATIVE_APP_ROLE_READ_PARITY: objects='+str(total))
    say('PASS_C1_NATIVE_HMAC_REJECTS_TAMPER_AND_UNKNOWN_ACTOR')
    say('PASS_C1_NATIVE_NO_DIRECT_VAULT_OR_SECRET_ACCESS')

def report(data):
    keydir()
    path=KEY_DIR/('native_preview_'+dt.datetime.now(dt.timezone.utc).strftime('%Y%m%dT%H%M%SZ')+'_'+secrets.token_hex(3)+'.json')
    with path.open('x',encoding='utf-8') as out:
        os.fchmod(out.fileno(),0o600)
        json.dump(data,out,indent=2,sort_keys=True)
    say('PRIVATE_REPORT: '+str(path))

def get_http(url):
    try:
        with urllib.request.urlopen(url,timeout=4) as res:return res.status
    except urllib.error.HTTPError as err:return err.code
    except Exception:return None

def await_http(url,expected,proc,service):
    deadline=time.monotonic()+85
    while time.monotonic()<deadline:
        if proc.poll() is not None:halt(f'BLOCKED_LOCAL_PROCESS_EXITED service={service} exit={proc.returncode}')
        if get_http(url)==expected and proc.poll() is None:return
        time.sleep(.8)
    halt(f'BLOCKED_LOCAL_HTTP_SMOKE_TIMEOUT service={service}')

def local_reader_config():
    from dotenv import dotenv_values

    storage = dotenv_values(ROOT / '.env.spark.local')
    backend = dotenv_values(BACKEND / '.env')
    root = Path(os.getenv('STUDIO_BATCH_STORAGE_ROOT') or storage.get('STUDIO_PARQUET_HOST_PATH') or '').expanduser()
    token = Path(os.getenv('STUDIO_PARQUET_READER_TOKEN_FILE') or
                 backend.get('STUDIO_PARQUET_READER_TOKEN_FILE') or
                 storage.get('STUDIO_PARQUET_READER_SECRET_FILE') or '').expanduser()
    worker_python = ROOT / 'data-studio-worker/.venv/bin/python'
    if not (root.is_absolute() and root.is_dir() and token.is_absolute() and token.is_file()
            and worker_python.is_file()):
        halt('BLOCKED_LOCAL_PARQUET_READER_CONFIG')
    port = next((value for value in range(8090, 8100) if port_free(value)), None)
    if port is None:
        halt('BLOCKED_LOCAL_NO_FREE_PARQUET_PORT')
    return worker_python, port, root, token


def local_backend_env(env):
    backend_env = env.copy()
    prefixes = (Path('/opt/homebrew'), Path('/usr/local'))
    if os.uname().machine == 'x86_64':
        prefixes = prefixes[::-1]
    for prefix in prefixes:
        libraries = prefix / 'opt/openssl@3/lib'
        if all((libraries / name).is_file() for name in ('libssl.3.dylib', 'libcrypto.3.dylib')):
            previous = backend_env.get('DYLD_LIBRARY_PATH')
            backend_env['DYLD_LIBRARY_PATH'] = f'{libraries}:{previous}' if previous else str(libraries)
            break
    return backend_env


def native_pipeline_worker_env(password, storage_root, worker_python, *, direct_sources=False, native_sql_ips=(), native_sql_cert_ips=()):
    if not password:
        halt('BLOCKED_NATIVE_PIPELINE_WORKER_PASSWORD_REQUIRED')
    allowed = ('PATH', 'HOME', 'LANG', 'LC_ALL', 'JAVA_HOME', 'SPARK_HOME', 'SPARK_CONF_DIR')
    worker_env = {key: os.environ[key] for key in allowed if key in os.environ}
    worker_env.update({
        'C1_PIPELINE_WORKER_ENABLED': 'YES_LOCAL_ONLY',
        'C1_PIPELINE_WORKER_PASSWORD': password,
        'STUDIO_BATCH_STORAGE_ROOT': str(storage_root),
        'STUDIO_BATCH_DRIVER_MODE': 'local',
        'STUDIO_BATCH_LOCAL_PYTHON': str(worker_python),
        'STUDIO_BATCH_LOCAL_SCRIPT': str(ROOT/'data-studio-worker/run_batch.py'),
        'STUDIO_SPARK_MASTER': 'local[2]',
        'PYTHONUNBUFFERED': '1', 'PYTHONDONTWRITEBYTECODE': '1',
    })
    if direct_sources:
        if not set(native_sql_cert_ips).issubset(native_sql_ips):
            halt('BLOCKED_NATIVE_PIPELINE_NETWORK_POLICY')
        sqlserver_jar = ROOT/'data-studio-worker/drivers/mssql-jdbc-12.4.1.jre11.jar'
        postgres_jar = ROOT/'data-studio-worker/drivers/postgresql-42.7.14.jar'
        if not sqlserver_jar.is_file() or not postgres_jar.is_file():
            halt('BLOCKED_NATIVE_PIPELINE_JDBC_DRIVERS_MISSING')
        worker_env.update({
            'C1_PIPELINE_DIRECT_SOURCES': 'YES_LOCAL_ONLY',
            'C1_PIPELINE_ALLOWED_IPS': ','.join(native_sql_ips),
            'C1_PIPELINE_TRUSTED_CERT_IPS': ','.join(native_sql_cert_ips),
            'C1_STUDIO_CONNECTION_VAULT_KEY_FILE': str(CONNECTION_VAULT_KEY_FILE),
            'STUDIO_SQL_ALLOW_PRIVATE': 'true' if native_sql_ips else 'false',
            'STUDIO_SQL_ALLOWED_NETWORKS': ','.join(f'{ip}/32' if ':' not in ip else f'{ip}/128' for ip in native_sql_ips),
            'STUDIO_SQLSERVER_JDBC_JAR': str(sqlserver_jar),
            'STUDIO_POSTGRESQL_JDBC_JAR': str(postgres_jar),
        })
    if not worker_env.get('JAVA_HOME'):
        for candidate in (Path('/opt/homebrew/opt/openjdk@17'), Path('/usr/local/opt/openjdk@17')):
            if (candidate/'bin/java').is_file():
                worker_env['JAVA_HOME'] = str(candidate)
                break
    return worker_env


def postgres_worker_tls_env(configuration, directory):
    endpoint, name, ca_file = configuration
    address, _ = endpoint.rsplit(':', 1)
    hosts = Path(directory)/'hosts'
    hosts.write_text(f'127.0.0.1 localhost {socket.gethostname()}\n{address} {name}\n',encoding='ascii')
    return {
        'STUDIO_SPARK_POSTGRESQL_TLS_ENDPOINT': endpoint,
        'STUDIO_SPARK_POSTGRESQL_TLS_NAME': name,
        'STUDIO_SPARK_POSTGRESQL_TLS_CA': ca_file,
        'STUDIO_SPARK_POSTGRESQL_TLS_HOSTS_FILE': str(hosts),
    }


def start_local(apppass, *, native_access=False, native_connections=False, native_sql_ips=(), native_sql_cert_ips=(), native_postgres_tls=None, native_typesense_endpoints=(), native_typesense_http=(), pipeline_drafts=False, pipeline_worker_password=None, pipeline_direct=False, scheduler_trial=False, dashboard_drafts=False, native_provider_trial=False):
    if not (FRONTEND/'node_modules').is_dir():halt('BLOCKED_FRONTEND_DEPENDENCIES_MISSING')
    if not (FRONTEND/'vite.config.ts').is_file():halt('BLOCKED_FRONTEND_VITE_CONFIG_MISSING')
    vite=(FRONTEND/'vite.config.ts').read_text(encoding='utf-8')
    if 'CORE_DEV_API_TARGET' not in vite or '/voice-api' not in vite:
        halt('BLOCKED_VITE_PROXY_SIGNATURE_CHANGED')
    backend_port = next((port for port in range(5011, 5021) if port_free(port)), None)
    vite_port = next((port for port in range(5173, 5183) if port_free(port)), None)
    if backend_port is None or vite_port is None:
        halt('BLOCKED_LOCAL_NO_FREE_TRIAL_PORTS')
    backend_url = f'http://127.0.0.1:{backend_port}'
    vite_url = f'http://127.0.0.1:{vite_port}'
    worker_python, reader_port, storage_root, reader_token = local_reader_config()
    reader_url = f'http://127.0.0.1:{reader_port}'
    env=os.environ.copy()
    env.pop('C1_PIPELINE_WORKER_PASSWORD', None)
    # The PostgreSQL superuser secret is used only by this orchestration
    # process. Never transmit it to Flask, Vite, or other runtime children.
    env.pop('C1_STUDIO_MAIN_ADMIN_PASSWORD', None)
    env.pop('PGPASSWORD', None)
    env.update({
        'CORE_IDENTITY_PASSWORD_PROVIDER':'postgres',
        'CORE_IDENTITY_PG_ENABLE_WRITES':'YES_LOCAL_ONLY',
        'CORE_IDENTITY_PG_HOST':'127.0.0.1','CORE_IDENTITY_PG_PORT':'5433',
        'CORE_IDENTITY_PG_DATABASE':'coreanalytics','CORE_IDENTITY_PG_USER':'coreanalytics_app',
        'CORE_IDENTITY_PG_PASSWORD':apppass,
        'CORE_IDENTITY_PG_MANAGEMENT_READ_PROVIDER':'postgres',
        'CORE_C1_GROUP_CANDIDATE':'DISABLED_LOCAL_READ_ONLY',
        'CORE_C1_GROUP_PG_DATABASE':'coreanalytics',
        'CORE_IDENTITY_PG_RESET_ENABLED':'NO_LOCAL_MAIN',
        'CORE_IDENTITY_PG_CHANGE_PASSWORD_ENABLED':'NO_LOCAL_MAIN',
        'CORE_DEV_API_TARGET':backend_url,
        'STUDIO_PARQUET_READER_URL':reader_url,
        'STUDIO_PARQUET_READER_TOKEN_FILE':str(reader_token),
        'C1_STUDIO_TRIAL_BACKEND_PORT':str(backend_port),
        'C1_STUDIO_NATIVE_PREVIEW_ENABLED':'YES_LOCAL_ONLY',
        'C1_STUDIO_NATIVE_ACCESS_ENABLED':'YES_LOCAL_ONLY' if native_access else '',
        'C1_STUDIO_PREVIEW_KEY_FILE':str(KEY_FILE),
        'C1_STUDIO_NATIVE_PIPELINE_DRAFTS':'YES_LOCAL_ONLY' if pipeline_drafts else '',
        'C1_STUDIO_NATIVE_PIPELINE_RUNTIME':'YES_LOCAL_ONLY' if pipeline_worker_password is not None else '',
        'C1_STUDIO_NATIVE_PIPELINE_OUTPUTS':'YES_LOCAL_ONLY' if pipeline_worker_password is not None else '',
        'C1_STUDIO_NATIVE_CHART_QUERY':'YES_LOCAL_ONLY' if native_connections or pipeline_worker_password is not None else '',
        'C1_STUDIO_NATIVE_CHARTS':'YES_LOCAL_ONLY' if native_connections or pipeline_worker_password is not None else '',
        'VITE_STUDIO_NATIVE_CHARTS':'YES_LOCAL_ONLY' if native_connections or pipeline_worker_password is not None else '',
        'C1_STUDIO_NATIVE_SCHEDULE_DRAFTS':'YES_LOCAL_ONLY' if scheduler_trial else '',
        'C1_STUDIO_NATIVE_SCHEDULER_RUNTIME':'YES_LOCAL_ONLY' if scheduler_trial else '',
        'VITE_STUDIO_NATIVE_SCHEDULER':'YES_LOCAL_ONLY' if scheduler_trial else '',
        'C1_STUDIO_NATIVE_DASHBOARD_DRAFTS':'YES_LOCAL_ONLY' if dashboard_drafts else '',
        'VITE_STUDIO_NATIVE_DASHBOARD_DRAFTS':'YES_LOCAL_ONLY' if dashboard_drafts else '',
        'C1_STUDIO_NATIVE_PIPELINE_DIRECT':'YES_LOCAL_ONLY' if pipeline_direct else '',
        'VITE_STUDIO_NATIVE_PIPELINE_DRAFTS':'YES_LOCAL_ONLY' if pipeline_drafts else '',
        'VITE_STUDIO_NATIVE_PIPELINE_RUNTIME':'YES_LOCAL_ONLY' if pipeline_worker_password is not None else '',
        'VITE_STUDIO_NATIVE_PIPELINE_DIRECT':'YES_LOCAL_ONLY' if pipeline_direct else '',
        'C1_STUDIO_NATIVE_CONNECTIONS_ENABLED':'YES_LOCAL_ONLY' if native_connections else '',
        'C1_STUDIO_CONNECTION_VAULT_KEY_FILE':str(CONNECTION_VAULT_KEY_FILE),
        'C1_STUDIO_NATIVE_SQL_PRIVATE_IPS':','.join(native_sql_ips) if native_connections else '',
        'C1_STUDIO_NATIVE_SQL_TRUST_CERT_IPS':','.join(native_sql_cert_ips) if native_connections else '',
        'C1_STUDIO_NATIVE_TYPESENSE_ENDPOINTS':','.join(native_typesense_endpoints) if native_connections else '',
        'C1_STUDIO_NATIVE_TYPESENSE_HTTP_ENDPOINTS':','.join(native_typesense_http) if native_connections else '',
        'VITE_STUDIO_NATIVE_CONNECTIONS_TRIAL':'YES_LOCAL_ONLY' if native_connections else '',
        'VITE_STUDIO_PROVIDER':'postgres' if native_provider_trial else '',
        'PYTHONUNBUFFERED':'1','PYTHONDONTWRITEBYTECODE':'1',
        'STUDIO_OBJECT_ACCESS_PROVIDER':'beam',
    })
    logs=KEY_DIR/'local_logs';logs.mkdir(parents=True,exist_ok=True,mode=0o700)
    os.chmod(logs,0o700)
    logs=Path(tempfile.mkdtemp(prefix='trial-',dir=logs))
    say(f'LOCAL_LOGS: {logs}')
    processes=[]
    services = []
    postgres_worker_tls = None
    try:
        worker_env = None
        if pipeline_worker_password is not None:
            worker_env = local_backend_env(native_pipeline_worker_env(
                pipeline_worker_password, storage_root, worker_python, direct_sources=pipeline_direct,
                native_sql_ips=native_sql_ips, native_sql_cert_ips=native_sql_cert_ips))
            if pipeline_direct and native_postgres_tls is not None:
                postgres_worker_tls = tempfile.TemporaryDirectory(prefix='c1-pg-worker-tls-',dir='/tmp')
                worker_env.update(postgres_worker_tls_env(native_postgres_tls,postgres_worker_tls.name))
            check = subprocess.run([str(PYTHON), '-m', 'app.services.studio_native_pipeline_worker_main', '--check'],
                cwd=BACKEND, env=worker_env, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=15)
            if check.returncode:
                halt('BLOCKED_NATIVE_PIPELINE_WORKER_PREFLIGHT')
            say('PASS_NATIVE_PIPELINE_WORKER_PREFLIGHT')
        scheduler_env = None
        if scheduler_trial:
            if worker_env is None:halt('BLOCKED_NATIVE_SCHEDULER_WORKER_REQUIRED')
            scheduler_env = worker_env.copy()
            scheduler_env.pop('C1_STUDIO_CONNECTION_VAULT_KEY_FILE',None)
            scheduler_env['C1_SCHEDULER_ENABLED']='YES_LOCAL_ONLY'
            check = subprocess.run([str(PYTHON),'-m','app.services.studio_native_scheduler_worker','check'],
                cwd=BACKEND,env=scheduler_env,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL,timeout=15)
            if check.returncode:halt('BLOCKED_NATIVE_SCHEDULER_WORKER_PREFLIGHT')
            say('PASS_NATIVE_SCHEDULER_WORKER_PREFLIGHT')
        with (logs/'parquet-reader.log').open('w') as out:
            os.fchmod(out.fileno(),0o600)
            reader = subprocess.Popen([str(worker_python), '-u', 'dev_server.py'],
                cwd=ROOT/'data-studio-worker/reader', env={
                    'PATH': os.defpath,
                    'STUDIO_BATCH_STORAGE_ROOT': str(storage_root),
                    'STUDIO_PARQUET_READER_TOKEN_FILE': str(reader_token),
                    'STUDIO_LOCAL_READER_PORT': str(reader_port),
                }, stdout=out, stderr=subprocess.STDOUT, start_new_session=True)
            processes.append(reader)
            services.append('Parquet reader')
        await_http(f'{reader_url}/internal/output-page',405,reader,'Parquet reader')
        backend_env = local_backend_env(env)
        for key, value in zip(('ENDPOINT', 'NAME', 'CA'), native_postgres_tls or ('', '', ''), strict=True):
            backend_env[f'C1_STUDIO_NATIVE_POSTGRES_TLS_{key}'] = value
        with (logs/'backend.log').open('w') as out:
            os.fchmod(out.fileno(),0o600)
            p=subprocess.Popen([str(PYTHON),'-u','-m','tests.run_c1_local_main_native_guarded'],
                cwd=BACKEND,env=backend_env,stdout=out,stderr=subprocess.STDOUT,start_new_session=True)
            processes.append(p)
            services.append('Flask')
        with (logs/'vite.log').open('w') as out:
            os.fchmod(out.fileno(),0o600)
            p=subprocess.Popen(['npm','run','dev','--','--host','127.0.0.1','--port',str(vite_port),'--strictPort'],
                cwd=FRONTEND,env={k: v for k, v in env.items() if k not in (
                    'CORE_IDENTITY_PG_PASSWORD', 'CORE_PASSWORD_RESET_SECRET',
                    'BEAM_X_TOKEN', 'STUDIO_PARQUET_READER_TOKEN_FILE',
                    'SMTP_PASSWORD', 'SMTP_PASS',
                )},stdout=out,stderr=subprocess.STDOUT,start_new_session=True)
            processes.append(p)
            services.append('Vite')
        await_http(f'{backend_url}/api/studio/native-preview/catalog/CONNECTION',401,processes[1],'Flask')
        await_http(f'{vite_url}/',200,processes[2],'Vite')
        await_http(f'{vite_url}/voice-api/api/studio/native-preview/catalog/CONNECTION',401,processes[2],'Vite')
        if native_access:
            await_http(f'{vite_url}/voice-api/api/studio/native-preview/history/CHART/'
                       '00000000-0000-0000-0000-000000000001',401,processes[2],'Vite')
        if native_connections:
            await_http(f'{vite_url}/voice-api/api/studio/native-connections',401,processes[2],'Vite')
        if native_connections and pipeline_direct:
            await_http(f'{vite_url}/voice-api/api/studio/native-connections/stored-jobs',401,processes[2],'Vite')
        if pipeline_worker_password is not None:
            await_http(f'{vite_url}/voice-api/api/studio/native-pipeline-outputs',401,processes[2],'Vite')
        if dashboard_drafts:
            await_http(f'{vite_url}/voice-api/api/studio/native-designer/dashboards',401,processes[2],'Vite')
        await_http(f'{backend_url}/api/auth/login',405,processes[1],'Flask')
        if worker_env is not None:
            with (logs/'pipeline-worker.log').open('w') as out:
                os.fchmod(out.fileno(),0o600)
                p=subprocess.Popen([str(PYTHON),'-u','-m','app.services.studio_native_pipeline_worker_main'],
                    cwd=BACKEND,env=worker_env,stdout=out,stderr=subprocess.STDOUT,start_new_session=True)
                processes.append(p)
                services.append('Native pipeline worker')
            say('NATIVE_PIPELINE_WORKER_TRIAL: ' + ('Fixed Input and Direct datasets' if pipeline_direct else 'Fixed Input only'))
        if scheduler_env is not None:
            with (logs/'native-scheduler.log').open('w') as out:
                os.fchmod(out.fileno(),0o600)
                p=subprocess.Popen([str(PYTHON),'-u','-m','app.services.studio_native_scheduler_worker','serve'],
                    cwd=BACKEND,env=scheduler_env,stdout=out,stderr=subprocess.STDOUT,start_new_session=True)
                processes.append(p)
                services.append('Native scheduler')
            say('NATIVE_SCHEDULER_TRIAL: active schedules enqueue native pipelines')
        say('PASS_C1_NATIVE_LOCAL_HTTP_AND_VITE_PROXY_ANONYMOUS_GUARDS')
        say(f'LOCAL_UI: {vite_url}')
        if native_postgres_tls is not None:
            say(f'NATIVE_POSTGRES_TLS_CONFIGURED: {native_postgres_tls[0]} ({native_postgres_tls[1]})')
        say('AUTHENTICATED_PREVIEW: /voice-api/api/studio/native-preview/catalog/CONNECTION')
        if native_provider_trial:
            say('DATA_STUDIO_PROVIDER_TRIAL: POSTGRESQL_CATALOG')
        else:
            say('BEAM SERVES THE EXISTING DATA STUDIO ROUTES.')
        if native_connections:
            say('NATIVE_CONNECTIONS_TRIAL: open Data Studio > Connections')
        if dashboard_drafts:
            say('NATIVE_DASHBOARD_TRIAL: drafts and private publication')
        if env.get('C1_STUDIO_NATIVE_ACCESS_ENABLED') == 'YES_LOCAL_ONLY':
            say('NATIVE_ACCESS_TRIAL: /voice-api/api/studio/native-preview/access/<kind>/<id>')
        say('Press Ctrl+C to stop only these local processes; PostgreSQL remains running.')
        while True:
            for service, proc in zip(services, processes):
                if proc.poll() is not None:
                    halt(f'BLOCKED_LOCAL_PROCESS_STOPPED service={service} exit={proc.returncode}')
            time.sleep(1)
    finally:
        for p in reversed(processes):
            if p.poll() is None:
                try:os.killpg(p.pid,signal.SIGTERM)
                except (OSError,ProcessLookupError):pass
        for p in reversed(processes):
            try:p.wait(timeout=8)
            except subprocess.TimeoutExpired:
                if p.poll() is None:
                    os.killpg(p.pid,signal.SIGKILL);p.wait(timeout=3)
        if postgres_worker_tls is not None:
            postgres_worker_tls.cleanup()

def selftest():
    key=b'k'*32;actor=str(uuid.uuid4());epoch,nonce,sig=sign(key,actor,'DATASET','*',1700000000,str(uuid.uuid4()))
    expected=hmac.new(key,f'{actor}|DATASET|*|{epoch}|{nonce}'.encode(),hashlib.sha256).hexdigest()
    assert sig==expected
    assert sum(TYPES.values())==41
    assert set(TYPES)=={'CONNECTION','DATASET','PIPELINE','CHART','SCHEDULE','DASHBOARD'}
    # Regression: ACL checks must resolve via pg_catalog OID, not a restricted
    # relation name that requires schema USAGE.
    class _FakeConn:
        def execute(self, sql, params):
            assert 'pg_catalog.pg_class' in sql
            assert 'c.oid' in sql
            assert 'ca_studio_preview.signing_secret' not in sql
            assert params == ('SELECT','ca_studio_preview','signing_secret')
            return self
        def fetchone(self):return {'relation_oid':123,'allowed':False}
    assert app_acl_table(_FakeConn(),'ca_studio_preview','signing_secret','SELECT') is False
    print('PASS_C1_NATIVE_OFFLINE_SELFTEST')

def main():
    cli=argparse.ArgumentParser(description=__doc__)
    cli.add_argument('--plan',action='store_true',help='Strictly read-only DB readiness, no DDL')
    cli.add_argument('--apply',action='store_true',help='Explicitly install read-only native preview')
    cli.add_argument('--local',action='store_true',help='Start guarded Mac Flask/Vite trial after checks')
    cli.add_argument('--selftest',action='store_true')
    args=cli.parse_args()
    if args.selftest:return selftest()
    if args.plan and args.apply:halt('BLOCKED_CONFLICTING_MODES')
    if args.local and not args.apply:halt('BLOCKED_LOCAL_REQUIRES_APPLY')
    guarded_path()
    keydir()
    pgpass=getpass.getpass('PostgreSQL postgres password (MAIN, local): ')
    if not pgpass:halt('BLOCKED_MISSING_ADMIN_PASSWORD')
    apppass=getpass.getpass('PostgreSQL coreanalytics_app password (MAIN, local): ')
    if not apppass:halt('BLOCKED_MISSING_APP_PASSWORD')
    with connect('postgres',pgpass) as pg:
        actor=check_main(pg)
        existing=check_existing(pg,key_read())
    installed=existing
    if args.apply and not existing:
        say('Scope: install only isolated signed read-only preview function. NO BEAM/provider cutover.')
        say('This creates ca_studio_preview schema and a function, NOT source data changes.')
        if input('Type exactly '+CONSENT+': ').strip()!=CONSENT:
            halt('BLOCKED_APPROVAL_MISSING_NO_WRITES')
        backup(pgpass)
        secret=secrets.token_bytes(32)
        with connect('postgres',pgpass,readonly=False) as pg:
            if check_existing(pg,None):halt('BLOCKED_CONCURRENT_PREVIEW_INSTALL')
            check_main(pg)
            # Explicit transaction with no partially applied DDL on failure.
            install(pg,secret)
            pg.commit()
        try:key_write(secret)
        except FileExistsError:halt('BLOCKED_KEY_FILE_RACE_AFTER_INSTALL')
        installed=True
    if installed:
        with connect(APP_ROLE,apppass) as app:
            app_checks(app,actor,key_read())
    else:
        say('NOT_INSTALLED: read-only native preview gateway. --apply needed.')
    report({
        'component':'C1_NATIVE_STUDIO_SHADOW_PREVIEW','target_db':DBNAME,
        'metadata_objects':41,'source_documents_or_snapshots':33,'preview_installed':installed,
        'metadata_read_ready':installed,'write_ready':False,'runtime_ready':False,
        'full_beam_independence':False,
        'unmigrated':['DATASET_FULL_SQL','SCHEDULE_FULL_DEFINITIONS_AND_HISTORY',
          'ALL_HISTORICAL_VERSIONS','CONNECTION_REKEY','ETL_AND_PARQUET_NATIVE_PARITY',
          'CHART_AND_DASHBOARD_EXECUTION_PARITY'],
        'provider':'BEAM','non_identity_write_fence':True,
    })
    say('METADATA_READ_PREVIEW: '+('PASS' if installed else 'NOT_INSTALLED'))
    say('NATIVE_WRITE_READY: BLOCKED | NATIVE_RUNTIME_READY: BLOCKED | FULL_BEAM_INDEPENDENCE: FALSE')
    if args.local and installed:start_local(apppass)

if __name__=='__main__':
    try:main()
    except KeyboardInterrupt:
        print('\nSTOPPED_C1_NATIVE_LOCAL_TRIAL: PostgreSQL remains unchanged by process stop.',flush=True)
    except Blocked as ex:
        print(str(ex),flush=True)
        sys.exit(2)
    except Exception as exc:
        # Provide a safe, actionable diagnostic token without raw SQL, server
        # error messages, source hostnames, passwords, or user data.
        state=getattr(exc,'sqlstate',None)
        if isinstance(state,str) and len(state)==5 and state.isalnum():
            code='POSTGRES_SQLSTATE_'+state
        elif isinstance(exc,(OSError,ConnectionError)):
            code='LOCAL_IO_OR_CONNECTIVITY'
        else:
            code='UNCLASSIFIED_'+type(exc).__name__
        print('BLOCKED_C1_NATIVE_SAFE_STOP: '+code,flush=True)
        sys.exit(2)
