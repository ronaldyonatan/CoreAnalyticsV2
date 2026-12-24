"""Run inside one candidate container. Never print credentials, targets or SQL errors."""
import os
from pathlib import Path
import sys
import time

service = os.environ['CORE_PG_POOL_SERVICE']
worker = service in ('studio-worker','studio-scheduler','historical-validation-worker','dataset-health-worker')
expected = 'coreanalytics_pipeline_worker' if worker else 'coreanalytics_app'
stage = 'configuration'


def verify():
    global stage
    if os.environ.get('CORE_PG_POOL_PROFILE') != 'production':
        raise ValueError('invalid pool profile')
    if service in ('voice-auth','studio-worker','historical-validation-worker'):
        from oss_parquet_storage import candidates_enabled, configured_storage, finish_activation
        if not candidates_enabled() or not configured_storage().candidates().prefix.endswith('/_candidates'):
            raise ValueError('candidate storage unavailable')
    if service in ('historical-validation-worker','dataset-health-worker'):
        import core_pg_pool as adapter
        from historical_validation_main import oss_configuration, check_privileges
        from oss_parquet_storage import configured_storage
        options, root, audits = oss_configuration(os.environ, configured_storage())
        if not all(os.access(p, os.W_OK) for p in (root, audits.root, '/tmp')):
            raise ValueError('scratch unavailable')
        connect = lambda: adapter.connect(**options)
    else:
        from app.services import core_pg_pool as adapter
        if worker:
            from app.services.studio_native_pipeline_worker_main import configuration, check_privileges
            options, root = configuration(os.environ)
            connect = lambda: adapter.connect(**options)
            if service == 'studio-worker':
                stage = 'worker imports'
                from app.services.studio_forensic_window_worker import WindowIngest
                from oss_parquet_storage import configured_storage
                stage = 'SQL Server query guard access'
                guard = Path(os.environ['STUDIO_SQLSERVER_QUERY_GUARD_JAR'])
                if not guard.is_file() or not os.access(guard, os.R_OK):
                    raise ValueError('guard unavailable')
                stage = 'worker storage and features'
                if (not os.access(root,os.W_OK) or configured_storage() is None or
                    os.environ.get('C1_PIPELINE_DIRECT_SOURCES')!='YES_LOCAL_ONLY' or
                    os.environ.get('STUDIO_DATASET_QUERY_SQLSERVER_ENABLED','').lower()!='true' or
                    any(os.getenv(k)!='oss' for k in ('STUDIO_DATASET_REFRESH','STUDIO_FORENSIC_WINDOWS'))):
                    raise ValueError('worker features unavailable')
        else:
            from app.services.identity_pg_connection import identity_connect as connect
            if service=='voice-auth':
                from app.routes.studio_dataset_refresh_api import refresh_enabled
                from app.services.studio_historical_validation import windows_enabled
                if (not refresh_enabled() or not windows_enabled() or os.getenv('CORE_USER_AVATAR_ENABLED')!='YES'
                    or os.getenv('CORE_SQL_QUERY_PRODUCTION')!='YES'):
                    raise ValueError('API features unavailable')
    stage = 'PostgreSQL TLS and role'
    with connect() as conn:
        row=conn.execute("""SELECT current_database(),current_user,session_user,ssl,pg_backend_pid()
                            FROM pg_stat_ssl WHERE pid=pg_backend_pid()""").fetchone()
        if row[:4] != ('coreanalytics',expected,expected,True):
            raise RuntimeError('profile mismatch')
        stage='PostgreSQL pool budget'
        database, role = conn.execute("""SELECT d.datconnlimit, r.rolconnlimit
            FROM pg_database d CROSS JOIN pg_roles r
            WHERE d.datname=current_database() AND r.rolname=current_user""").fetchone()
        worker_names = ('studio-worker','studio-scheduler','historical-validation-worker','dataset-health-worker')
        required = sum(cap for key,cap in adapter.LIMITS.items() if (key in worker_names)==worker)
        if (database>=0 and database<sum(adapter.LIMITS.values())) or (role>=0 and role<required):
            raise RuntimeError('pool budget exceeds configured limits')
        stage='worker grants'
        if service=='studio-worker':
            check_privileges(conn,direct_sources=True)
        if service=='historical-validation-worker':
            check_privileges(conn)
    stage='connection reuse'
    # Reset runs asynchronously. Wait for the idle connection before checkout.
    for _ in range(100):
        if adapter._pool.get_stats().get('pool_available',0):
            break
        time.sleep(.05)
    with connect() as conn:
        if conn.info.backend_pid != row[4] or adapter._pool.max_size != adapter.LIMITS[service]:
            raise RuntimeError('pool mismatch')
    if service=='studio-scheduler':
        stage='scheduler grants'
        from app.services.studio_native_scheduler_worker import preflight
        preflight(connect)
    adapter.close_pool()
    print('PASS',service,'TLS, pool',adapter.LIMITS[service],'limit role',role,'database',database,flush=True)


try:
    verify()
except Exception as exc:
    print('FAIL',service,stage,type(exc).__name__,file=sys.stderr)
    sys.exit(1)
