"""Explicit local entrypoint for a restricted PostgreSQL pipeline worker.

This process is not enabled automatically. Credentials are supplied through
C1_PIPELINE_WORKER_PASSWORD and must belong to the dedicated worker role.
"""
import argparse
import os
from app.services.studio_pg_transport import postgres_transport
from pathlib import Path

from app.services.core_pg_pool import connect as pg_connect

from app.services.studio_native_pipeline_dispatcher import native_dispatcher

WORKER_ROLE = 'coreanalytics_pipeline_worker'
FUNCTIONS = (
    'ca_studio.c1_pipeline_claim(uuid,integer)',
    'ca_studio.c1_pipeline_claim_recovery(uuid,integer)',
    'ca_studio.c1_pipeline_heartbeat(uuid,uuid,bigint,integer)',
    'ca_studio.c1_pipeline_leased_document(uuid,uuid,bigint)',
    'ca_studio.c1_pipeline_complete(uuid,uuid,bigint,text,jsonb,text)',
    'ca_studio.c1_pipeline_execution_authorize(uuid,uuid,bigint)',
)


def configuration(environ):
    if environ.get('C1_PIPELINE_WORKER_ENABLED') != 'YES_LOCAL_ONLY':
        raise ValueError('PIPELINE_WORKER_DISABLED')
    host = environ.get('C1_PIPELINE_WORKER_HOST', '127.0.0.1')
    try:
        transport = postgres_transport(environ, 'C1_PIPELINE_WORKER', host)
    except RuntimeError as exc:
        raise ValueError(str(exc)) from None
    try:
        port = int(environ.get('C1_PIPELINE_WORKER_PORT', '5433'))
    except (TypeError, ValueError):
        raise ValueError('PIPELINE_WORKER_PORT_INVALID') from None
    if not 1 <= port <= 65535:
        raise ValueError('PIPELINE_WORKER_PORT_INVALID')
    password = environ.get('C1_PIPELINE_WORKER_PASSWORD')
    if not password:
        raise ValueError('PIPELINE_WORKER_PASSWORD_REQUIRED')
    root = Path(environ.get('STUDIO_BATCH_STORAGE_ROOT', ''))
    if not root.is_absolute() or not root.is_dir():
        raise ValueError('PIPELINE_WORKER_STORAGE_INVALID')
    return dict(host=host, port=port, dbname='coreanalytics', user=WORKER_ROLE,
                password=password, application_name='coreanalytics_pipeline_worker', connect_timeout=5,
                options='-c statement_timeout=10000', **transport), root


def check_privileges(conn, *, expected_database='coreanalytics', expected_role=WORKER_ROLE, direct_sources=False):
    if os.getenv('CA_SHARED_SLOT'):
        from local_profile import DATABASE, WORKER
        expected_database, expected_role = DATABASE, WORKER
    # Fail closed if the credential is not the designated restricted login.
    row = conn.execute('''
        SELECT current_database(),current_user,session_user,
               rolcanlogin,rolsuper,rolcreaterole,rolcreatedb,rolbypassrls
        FROM pg_catalog.pg_roles WHERE rolname=current_user
    ''').fetchone()
    if not row or tuple(row[:3]) != (expected_database, expected_role, expected_role) or tuple(row[3:]) != (True, False, False, False, False):
        raise RuntimeError('PIPELINE_WORKER_ROLE_INVALID')
    if conn.execute('''SELECT EXISTS (SELECT 1 FROM pg_catalog.pg_auth_members m
                       JOIN pg_catalog.pg_roles r ON r.oid=m.member WHERE r.rolname=current_user)''').fetchone()[0]:
        raise RuntimeError('PIPELINE_WORKER_ROLE_MEMBERSHIP_INVALID')
    restricted_tables = (('ca_studio','job_run'), ('ca_studio','pipeline_output'),
                         ('ca_studio','object_document'), ('ca_studio','connection_vault'),
                         ('ca_studio_preview','signing_secret'))
    if direct_sources:
        restricted_tables += (('ca_studio','pipeline_source_snapshot'),('ca_studio','pipeline_destination_snapshot'))
    for schema, table in restricted_tables:
        # Resolve the OID through the public catalogs: this also works when the
        # worker intentionally lacks USAGE on the protected secret schema.
        row = conn.execute('''SELECT has_table_privilege(current_user,c.oid,
                                'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
                              FROM pg_catalog.pg_class c
                              JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace
                              WHERE n.nspname=%s AND c.relname=%s''', (schema,table)).fetchone()
        if not row or row[0]:
            raise RuntimeError('PIPELINE_WORKER_TABLE_PRIVILEGE_INVALID')
    functions = FUNCTIONS + (('ca_studio.c1_pipeline_direct_source(uuid,uuid,bigint,uuid)',
                              'ca_studio.c1_pipeline_direct_source_target(uuid,uuid,bigint,uuid,integer,integer)',
                              'ca_studio.c1_pipeline_destination_target(uuid,uuid,bigint,uuid)',
                              'ca_studio.c1_pipeline_claim(uuid,integer,boolean)',
                              'ca_studio.c1_pipeline_claim_recovery(uuid,integer,boolean)') if direct_sources else ())
    for function in functions:
        row = conn.execute("SELECT has_function_privilege(current_user,%s,'EXECUTE')", (function,)).fetchone()
        if not row or row[0] is not True:
            raise RuntimeError('PIPELINE_WORKER_FUNCTION_GRANT_MISSING')
    if conn.execute("SELECT has_function_privilege(current_user,'ca_studio.c1_pipeline_cancel(uuid)','EXECUTE')").fetchone()[0]:
        raise RuntimeError('PIPELINE_WORKER_CANCEL_GRANT_INVALID')


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--check', action='store_true', help='Check configuration and grants without processing jobs')
    args = parser.parse_args()
    options, root = configuration(os.environ)
    if os.getenv('STUDIO_PARQUET_STORAGE', 'local') != 'local':
        from oss_parquet_storage import configured_storage
        configured_storage()
    direct_sources = os.getenv('C1_PIPELINE_DIRECT_SOURCES') == 'YES_LOCAL_ONLY'
    allowed_ips = tuple(filter(None, os.getenv('C1_PIPELINE_ALLOWED_IPS', '').split(',')))
    trusted_cert_ips = tuple(filter(None, os.getenv('C1_PIPELINE_TRUSTED_CERT_IPS', '').split(',')))
    if not set(trusted_cert_ips).issubset(allowed_ips):
        raise ValueError('PIPELINE_WORKER_NETWORK_POLICY_INVALID')
    if direct_sources and not os.getenv('C1_STUDIO_CONNECTION_VAULT_KEY_FILE'):
        raise ValueError('PIPELINE_WORKER_VAULT_KEY_REQUIRED')
    with pg_connect(**options) as conn:
        check_privileges(conn, direct_sources=direct_sources)
    if args.check:
        print('PASS_NATIVE_PIPELINE_WORKER_PREFLIGHT', flush=True)
        return
    native_dispatcher(lambda: pg_connect(**options), root, direct_sources=direct_sources,
                      allowed_ips=allowed_ips, trusted_cert_ips=trusted_cert_ips).run()


if __name__ == '__main__':
    main()
