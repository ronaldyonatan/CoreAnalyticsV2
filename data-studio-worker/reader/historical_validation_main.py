"""Dedicated opt-in validation worker. No HTTP interface."""
import logging
import os
import time
from pathlib import Path

from historical_audit_storage import LocalAuditStorage
from historical_validation_store import HistoricalStore
from historical_validation_worker import process_one

FUNCTIONS = (
    'ca_studio.historical_validation_worker_ping(uuid)',
    'ca_studio.historical_validation_retire_claim(uuid)',
    'ca_studio.historical_validation_retire_finish(uuid,uuid)',
    'ca_studio.historical_validation_setup_heartbeat(uuid,bigint,uuid,integer)',
    'ca_studio.historical_validation_setup_finish(uuid,bigint,uuid,boolean)',
    'ca_studio.historical_validation_claim(uuid,integer)',
    'ca_studio.historical_validation_heartbeat(uuid,uuid,bigint,uuid,integer)',
    'ca_studio.historical_validation_worker_fail(uuid,uuid,bigint,uuid)',
    'ca_studio.historical_validation_worker_complete(uuid,uuid,uuid,bigint,uuid,jsonb,uuid,text,bigint,uuid,uuid,bigint)',
)


def oss_configuration(env, storage):
    from historical_audit_storage import OssAuditStorage
    if (env.get('STUDIO_HISTORICAL_MODE') != 'oss' or env.get('STUDIO_PARQUET_STORAGE') != 'oss'
            or env.get('STUDIO_HISTORICAL_VALIDATION_LOCAL') or storage is None):
        raise ValueError('VALIDATION_OSS_DISABLED')
    host = env.get('C1_PIPELINE_WORKER_HOST', '')
    ca = Path(env.get('C1_PIPELINE_WORKER_SSLROOTCERT', ''))
    password = env.get('C1_PIPELINE_WORKER_PASSWORD')
    port = int(env.get('C1_PIPELINE_WORKER_PORT', '0'))
    if not host or ',' in host or '/' in host or not 1 <= port <= 65535 or not password or not ca.is_absolute() or not ca.is_file():
        raise ValueError('VALIDATION_OSS_POSTGRES_INVALID')
    root = Path(env.get('STUDIO_BATCH_STORAGE_ROOT', ''))
    if not root.is_absolute() or not root.is_dir() or root.is_symlink() or root.stat().st_mode & 0o077:
        raise ValueError('VALIDATION_ROOT_INVALID')
    options = dict(host=host, port=port, dbname='coreanalytics', user='coreanalytics_pipeline_worker',
                   password=password, connect_timeout=5, sslmode='verify-full', sslrootcert=str(ca),
                   gssencmode='disable', options='-c statement_timeout=10000', application_name='historical_validation_worker')
    return options, root, OssAuditStorage(env.get('STUDIO_HISTORICAL_AUDIT_ROOT',''), storage)


def configuration(env):
    if env.get('STUDIO_HISTORICAL_VALIDATION_LOCAL') != 'YES_LOCAL_ONLY':
        raise ValueError('VALIDATION_WORKER_DISABLED')
    # This trial intentionally cannot be pointed at production or OSS.
    if env.get('C1_PIPELINE_WORKER_HOST') != 'postgres-db' or env.get('STUDIO_PARQUET_STORAGE','local') != 'local':
        raise ValueError('VALIDATION_LOCAL_ONLY')
    if not env.get('C1_PIPELINE_WORKER_PASSWORD'):
        raise ValueError('VALIDATION_PASSWORD_REQUIRED')
    root=Path(env.get('STUDIO_BATCH_STORAGE_ROOT',''))
    audit=Path(env.get('STUDIO_HISTORICAL_AUDIT_ROOT',''))
    if not root.is_absolute() or not root.is_dir() or root.is_symlink(): raise ValueError('VALIDATION_ROOT_INVALID')
    audit_store=LocalAuditStorage(audit)
    try: port=int(env.get('C1_PIPELINE_WORKER_PORT','5432'))
    except ValueError: raise ValueError('VALIDATION_PORT_INVALID') from None
    if port != 5432: raise ValueError('VALIDATION_LOCAL_ONLY')
    options = {'host':'postgres-db','port':port,'dbname':'coreanalytics','user':'coreanalytics_pipeline_worker',
             'password':env['C1_PIPELINE_WORKER_PASSWORD'],'connect_timeout':5,
             'options':'-c statement_timeout=10000','application_name':'historical_validation_worker'}
    if env.get('CA_SHARED_SLOT'):
        from local_profile import physical
        options.update(sslmode='verify-full',sslrootcert='/run/studio/pg-ca.crt',gssencmode='disable')
        if not env.get('CORE_PG_POOL_SERVICE'):
            options = physical(options, True)
    return options,root,audit_store


def check_privileges(conn):
    row=conn.execute('''SELECT current_database(),current_user,session_user,rolcanlogin,rolsuper,rolcreaterole,rolcreatedb,rolbypassrls
                        FROM pg_catalog.pg_roles WHERE rolname=current_user''').fetchone()
    database, worker = 'coreanalytics', 'coreanalytics_pipeline_worker'
    if os.getenv('CA_SHARED_SLOT'):
        from local_profile import DATABASE, WORKER
        database, worker = DATABASE, WORKER
    if not row or tuple(row) != (database,worker,worker,True,False,False,False,False):
        raise RuntimeError('VALIDATION_WORKER_ROLE_INVALID')
    if conn.execute('SELECT EXISTS (SELECT 1 FROM pg_catalog.pg_auth_members m JOIN pg_catalog.pg_roles r ON r.oid=m.member WHERE r.rolname=current_user)').fetchone()[0]:
        raise RuntimeError('VALIDATION_WORKER_ROLE_INVALID')
    for table in ('historical_validation_policy','historical_validation_event','historical_validation_audit','historical_validation_worker_health','historical_validation_setup','historical_validation_retired_candidate'):
        if conn.execute("SELECT has_table_privilege(current_user,%s,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')",('ca_studio.'+table,)).fetchone()[0]:
            raise RuntimeError('VALIDATION_WORKER_PRIVILEGES_INVALID')
    for function in FUNCTIONS:
        if not conn.execute("SELECT has_function_privilege(current_user,%s,'EXECUTE')",(function,)).fetchone()[0]:
            raise RuntimeError('VALIDATION_WORKER_PRIVILEGES_INVALID')


def main():
    if os.getenv('CORE_PG_POOL_SERVICE'):
        # The local Compose build installs the same adapter as the pipeline worker.
        from core_pg_pool import connect
    else:
        from psycopg import connect
    storage = None
    if os.getenv('STUDIO_HISTORICAL_MODE') == 'oss':
        from oss_parquet_storage import configured_storage
        storage = configured_storage()
        options,root,audits = oss_configuration(os.environ, storage)
    else:
        options,root,audits=configuration(os.environ)
    with connect(**options) as conn: check_privileges(conn)
    store=HistoricalStore(lambda: connect(**options),root,audits,storage)
    log=logging.getLogger('historical_validation')
    while True:
        try:
            store.ping()
            if not process_one(store) and not store.retire_one(): time.sleep(5)
        except Exception as exc:
            # Do not log private connection strings, row contents, or SQL.
            log.error('Validation worker unavailable: %s',type(exc).__name__)
            time.sleep(10)


if __name__ == '__main__': main()
