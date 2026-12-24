"""Enable a single reviewed SQL source on the dedicated ND installation."""
import fcntl, json, os, time
from pathlib import Path
from uuid import UUID
from sql_access import check, compose, manifest, run, services, replace, up, verify, ip

probe = """
from tenant_service import studio
from app.routes.c1_studio_native_connections_api import _query_enabled, approved_connections
import os
assert approved_connections()=={os.environ['STUDIO_DATASET_QUERY_CONNECTION_ID']:'UserCA'}
assert _query_enabled('PREVIEW') and _query_enabled('SAVE')
fence=next(f for f in studio.before_request_funcs[None] if f.__name__=='_main_c1_native_write_fence')
for name in ('preview_sql_query','save_sql_query_dataset'):
    endpoint='c1_studio_native_connections.'+name
    rule=next(r for r in studio.url_map.iter_rules() if r.endpoint==endpoint)
    url=rule.rule.replace('<uuid:connection_id>',os.environ['STUDIO_DATASET_QUERY_CONNECTION_ID'])
    with studio.test_request_context(url,method='POST'):
        from flask import request
        assert request.endpoint==endpoint and fence() is None
with studio.test_request_context('/unlisted',method='POST'):
    assert fence() is not None
"""

def deploy():
    key=str(UUID(run('docker','exec','ca-nd-postgres-db-1','psql','-U','postgres','-d','coreanalytics','-Atc',
        """select connection_id from ca_studio.connection_metadata where connector_type='sqlserver'
        and server_host='172.16.20.174' and database_name='BI' and login_username='UserCA'
        and is_active and credential_state='READY'""")))
    old=manifest.read_bytes()
    cfg=json.loads(old)
    hashes=dict(line.split() for line in run(*compose,'config','--hash=*').splitlines())
    for name in services:
        check(hashes[name]==run('docker','inspect','ca-nd-'+name+'-1','--format','{{index .Config.Labels "com.docker.compose.config-hash"}}'))
        svc=cfg['services'][name]
        env=svc['environment']
        check('sql' in svc['networks'] and env['STUDIO_ALLOWED_SQL_HOSTS']==ip and env['STUDIO_SQL_ALLOWED_PORTS']=='1433')
        check(not env['STUDIO_DATASET_QUERY_CONNECTION_ID'] and not env['CORE_SQL_QUERY_PRODUCTION'])
        env.update(STUDIO_DATASET_QUERY_CONNECTION_ID=key,STUDIO_DATASET_QUERY_EXECUTION_LOGIN='UserCA',
                   STUDIO_DATASET_QUERY_SQLSERVER_ENABLED='true')
    gateway=cfg['services']['nd-gateway']
    env=gateway['environment']
    check(env['ND_TENANT']=='e2caeafa-645c-4d4e-bad2-575e8548e2b8' and env['STUDIO_SLOT']=='3c67be2e-70a4-4138-926f-4d1e1d1ed512')
    env.update(C1_STUDIO_NATIVE_SQL_QUERY_PREVIEW='YES_LOCAL_ONLY',C1_STUDIO_NATIVE_SQL_QUERY_SAVE='YES_LOCAL_ONLY')
    # Keep preview pinned like save, even for future connections in this slot.
    dest=':/app/app/routes/c1_studio_native_connections_api.py:ro'
    mount,=[v for v in gateway['volumes'] if v.endswith(dest)]
    source=Path(mount.split(':')[0]).read_text()
    marker='    if production_queries():\n        from app.services.studio_local_sqlserver_query import verify_local_base_tables'
    check(source.count(marker)==1)
    folder=Path(__file__).resolve().parent
    route=folder/'c1_studio_native_connections_api.py'
    route.write_text(source.replace(marker,"""    if (approved_connections().get(str(connection_id)) != 'UserCA'
            or target.get('login_username') != 'UserCA'):
        return _respond({'success': False, 'code': 'QUERY_CONNECTION_NOT_ENABLED'}, 403)
    if production_queries() or os.getenv('ND_TENANT'):
        from app.services.studio_local_sqlserver_query import verify_local_base_tables"""))
    route.chmod(0o644)
    gateway['volumes'][gateway['volumes'].index(mount)]=str(route)+dest
    with (folder/'previous.json').open('xb') as backup:
        backup.write(old)
    try:
        replace(json.dumps(cfg).encode())
        run(*compose,'config','--quiet')
        up()
        time.sleep(6)
        verify()
        run('docker','exec','-i','--user','185:185','ca-nd-nd-gateway-1','python','-B','-',stdin=probe)
        run('docker','exec','ca-nd-studio-worker-1','python','-B','-c',"""import os
assert os.path.isfile(os.environ['STUDIO_SQLSERVER_QUERY_GUARD_JAR'])
assert os.environ['C1_NATIVE_SQLSERVER_QUERY_TRIAL']=='YES_LOCAL_ONLY'
assert os.environ['STUDIO_DATASET_QUERY_SQLSERVER_ENABLED']=='true'
assert os.environ['STUDIO_DATASET_QUERY_EXECUTION_LOGIN']=='UserCA'""")
        print('PASS preview/save routes, connection pin, default fence and worker guard')
    except BaseException:
        replace(old)
        up()
        print('Rolled back')
        raise

if __name__=='__main__':
    os.umask(0o077)
    with open('/run/lock/coreanalytics-131.lock','w') as lock:
        fcntl.flock(lock,fcntl.LOCK_EX|fcntl.LOCK_NB)
        deploy()
