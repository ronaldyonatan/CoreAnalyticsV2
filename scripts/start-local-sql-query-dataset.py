"""Build and enable the reviewed SQL Server dataset trial on local Docker only."""
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import tempfile
import time

ROOT = Path(__file__).resolve().parents[1]
ACTOR = '397ebb69-2aab-4bb0-89b6-731c1b95ab13'
CONNECTION = '230b28a2-8812-4da6-9a6d-ef061608a8cc'


def run(args, *, data=None, env=None, capture=False):
    result = subprocess.run(args, cwd=ROOT, input=data, env=env,
        stdout=subprocess.PIPE if capture else None, stderr=subprocess.PIPE if capture else None, check=False)
    if result.returncode:
        raise RuntimeError('LOCAL_SQL_DATASET_SETUP_FAILED')
    return result.stdout if capture else None


def image(container):
    return run(['docker','inspect',container,'--format','{{.Config.Image}}'], capture=True).decode().strip()


def psql(sql):
    return run(['docker','exec','-i','postgres-db','sh','-c',
        'PGPASSWORD="$POSTGRES_PASSWORD" psql -X -U "$POSTGRES_USER" -d coreanalytics -At -v ON_ERROR_STOP=1'],
        data=sql.encode(), capture=True).decode()


def main():
    if (ROOT / '.env.native-mode').read_text().strip() != 'STUDIO_COMPOSE_TARGET=1':
        raise RuntimeError('LOCAL_MODE_REQUIRED')
    if run(['docker','context','show'], capture=True).strip() != b'desktop-linux':
        raise RuntimeError('LOCAL_DOCKER_CONTEXT_REQUIRED')
    permitted = {
        'coreanalyticsv2-voice-auth-1': {'coreanalytics-voice-auth:sql-preview-local','coreanalytics-voice-auth:sql-query-local','coreanalytics-voice-auth:cosmic-local'},
        'coreanalyticsv2-voice-dashboard-1': {'coreanalytics-dashboard:sql-preview-local','coreanalytics-dashboard:sql-query-local'},
        'coreanalyticsv2-studio-worker-1': {'coreanalytics-studio-worker:native','coreanalytics-studio-worker:sql-query-local'},
    }
    if any(image(container) not in allowed for container, allowed in permitted.items()):
        raise RuntimeError('LOCAL_IMAGE_BASELINE_REQUIRED')
    worker_base = run(['docker','inspect','coreanalyticsv2-studio-worker-1','--format','{{.Image}}'], capture=True).decode().strip()
    if not re.fullmatch(r'sha256:[0-9a-f]{64}', worker_base):
        raise RuntimeError('LOCAL_IMAGE_BASELINE_REQUIRED')
    run(['docker','tag',worker_base,'coreanalytics-query-worker-base:local'])
    if psql("SELECT count(*) FROM ca_studio.job_run WHERE run_status IN ('RUNNING','QUEUED');").strip() != '0':
        raise RuntimeError('LOCAL_WORKER_BUSY')
    source = r'''import re,sys
from app.routes.c1_studio_native_connections_api import runtime_call, _runtime_body
record=runtime_call(sys.argv[1],'SOURCE_TARGET',sys.argv[2])
if record.get('success') is not True: raise SystemExit(1)
target=_runtime_body(record,sys.argv[2])
name=target['login_username']
if target.get('connector_type')!='sqlserver' or not re.fullmatch(r'[A-Za-z_][A-Za-z0-9_.@\\-]{0,127}',name): raise SystemExit(1)
print(name)
'''
    login = run(['docker','exec','coreanalyticsv2-voice-auth-1','python','-c',source,ACTOR,CONNECTION], capture=True).decode().strip()
    if not re.fullmatch(r'[A-Za-z_][A-Za-z0-9_.@\\-]{0,127}', login) or login.casefold() in ('sa','dbo'):
        raise RuntimeError('LOCAL_READONLY_LOGIN_REQUIRED')
    with tempfile.TemporaryDirectory(prefix='coreanalytics-sql-dataset-') as folder:
        work = Path(folder)
        backend, worker, frontend = (work / item for item in ('backend','worker','frontend'))
        for path in (backend,worker,frontend): path.mkdir()
        def copy(source, dest): shutil.copy2(ROOT / source, dest)
        for filename in ('c1_studio_native_connections_api.py',):
            copy('voice-auth-backend/app/routes/'+filename, backend / filename)
        copy('voice-auth-backend/app/studio_native_runtime.py', backend / 'studio_native_runtime.py')
        for filename in ('studio_native_query_policy.py','studio_native_sqlserver_query.py','studio_local_sqlserver_query.py','studio_dashboard_designer.py','studio_chart_query.py'):
            copy('voice-auth-backend/app/services/'+filename, backend / filename)
        (backend/'Dockerfile').write_text('FROM coreanalytics-voice-auth:sql-preview-local\n'
            'COPY studio_native_runtime.py /app/app/\nCOPY c1_studio_native_connections_api.py /app/app/routes/\n'
            'COPY studio_native_query_policy.py studio_native_sqlserver_query.py studio_local_sqlserver_query.py studio_dashboard_designer.py studio_chart_query.py /app/app/services/\n')
        for filename in ('studio_batch_bindings.py','studio_native_pipeline_dispatcher.py','studio_dispatcher.py','studio_local_sqlserver_query.py'):
            copy('voice-auth-backend/app/services/'+filename, worker / filename)
        copy('data-studio-worker/app/batch_sources.py', worker / 'batch_sources.py')
        classes=work/'classes'; classes.mkdir()
        run(['javac','--release','11','-d',str(classes),str(ROOT/'data-studio-worker/jdbc-guard/src/main/java/com/coreanalytics/jdbc/GuardedSqlServerDriver.java')])
        run(['jar','cf',str(worker/'guard.jar'),'-C',str(classes),'.'])
        (worker/'Dockerfile').write_text('FROM coreanalytics-query-worker-base:local\n'
            'COPY studio_batch_bindings.py studio_native_pipeline_dispatcher.py studio_dispatcher.py studio_local_sqlserver_query.py /app/app/services/\n'
            'COPY batch_sources.py /opt/studio-worker/app/batch_sources.py\nCOPY guard.jar /opt/studio-worker/guard.jar\n'
            'RUN chmod a+r /opt/studio-worker/app/batch_sources.py /opt/studio-worker/guard.jar\n')
        run(['docker','build','--platform','linux/amd64','-t','coreanalytics-voice-auth:sql-query-local',str(backend)])
        run(['docker','build','--platform','linux/amd64','-t','coreanalytics-studio-worker:sql-query-local',str(worker)])
        env=os.environ.copy()
        env.update(VITE_STUDIO_NATIVE_SQL_QUERY_PREVIEW='YES_LOCAL_ONLY',VITE_STUDIO_NATIVE_SQL_QUERY_SAVE='YES_LOCAL_ONLY',
                   VITE_STUDIO_NATIVE_SQL_QUERY_CONNECTION_ID=CONNECTION)
        result=subprocess.run(['bash','scripts/build-local-postgres.sh'],cwd=ROOT/'voice-dashboard',env=env)
        if result.returncode: raise RuntimeError('LOCAL_FRONTEND_BUILD_FAILED')
        shutil.copytree(ROOT/'voice-dashboard/dist',frontend/'dist')
        (frontend/'Dockerfile').write_text('FROM coreanalytics-dashboard:sql-preview-local\nUSER root\n'
            'RUN rm -rf /usr/share/nginx/html/*\nCOPY dist/ /usr/share/nginx/html/\nRUN chmod -R a+rX /usr/share/nginx/html\n')
        run(['docker','build','--platform','linux/amd64','-t','coreanalytics-dashboard:sql-query-local',str(frontend)])
        if psql("SELECT count(*) FROM ca_studio.job_run WHERE run_status IN ('RUNNING','QUEUED');").strip() != '0':
            raise RuntimeError('LOCAL_WORKER_BUSY')
        backup_dir=ROOT/'.release-backups'; backup_dir.mkdir(mode=0o700,exist_ok=True)
        backup=backup_dir/('sql-query-input-context-'+str(int(time.time()))+'.sql')
        previous=psql("SELECT pg_get_functiondef('ca_studio.c1_pipeline_input_context(uuid,uuid,boolean)'::regprocedure);")
        fd=os.open(backup,os.O_WRONLY|os.O_CREAT|os.O_EXCL,0o600)
        with os.fdopen(fd,'w') as stream: stream.write(previous.rstrip().rstrip(';')+';\n')
        migrations=[ROOT/'voice-auth-backend/migrations/112_c1_native_sqlserver_query_create.sql',
                    ROOT/'voice-auth-backend/migrations/113_c1_native_sqlserver_query_authorization.sql',
                    ROOT/'voice-auth-backend/migrations/114_c1_native_sqlserver_query_edit.sql']
        psql('BEGIN;\n'+'\n'.join(path.read_text() for path in migrations)+'\nCOMMIT;\n')
        common={'STUDIO_DATASET_QUERY_CONNECTION_ID':CONNECTION}
        overlay={'services':{
            'voice-auth':{'image':'coreanalytics-voice-auth:sql-query-local','environment':{**common,
                'C1_STUDIO_NATIVE_SQL_QUERY_PREVIEW':'YES_LOCAL_ONLY','C1_STUDIO_NATIVE_SQL_QUERY_SAVE':'YES_LOCAL_ONLY'}},
            'voice-dashboard':{'image':'coreanalytics-dashboard:sql-query-local'},
            'studio-worker':{'image':'coreanalytics-studio-worker:sql-query-local','environment':{**common,
                'C1_NATIVE_SQLSERVER_QUERY_TRIAL':'YES_LOCAL_ONLY','STUDIO_DATASET_QUERY_SQLSERVER_ENABLED':'true',
                'STUDIO_DATASET_QUERY_EXECUTION_LOGIN':login,'STUDIO_SQLSERVER_QUERY_GUARD_JAR':'/opt/studio-worker/guard.jar'}}}}
        config=work/'compose.json'; config.write_text(json.dumps(overlay)); config.chmod(0o600)
        run(['docker','compose','--env-file','studio-compose.env','-f','docker-compose.native.yml',
             '-f','.env.voice-dns.yml','-f',str(config),'up','-d','--no-deps','voice-auth','studio-worker','voice-dashboard'])
    print('SQL dataset trial dipasang di Docker lokal; lanjutkan verifikasi ingest end-to-end.')


if __name__ == '__main__':
    try: main()
    except (OSError, RuntimeError, subprocess.TimeoutExpired) as exc:
        print('Penyiapan SQL dataset lokal berhenti:',str(exc) if isinstance(exc,RuntimeError) else type(exc).__name__,file=sys.stderr)
        raise SystemExit(1) from None
