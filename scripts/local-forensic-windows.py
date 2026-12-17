"""Build or install the incremental Forensics overlay on Docker Desktop only."""
import argparse
import json
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile

ROOT = Path(__file__).resolve().parents[1]
DOCKER = ['docker','--context','desktop-linux']
BASE = {
    'studio-worker':'coreanalytics-studio-worker:sql-query-local',
    'voice-auth':'coreanalytics-voice-auth:forensic-progress-local',
    'voice-dashboard':'coreanalytics-dashboard:executive-list-local',
}
IMAGES = {k:v.split(':')[0]+':forensic-windows-local' for k,v in BASE.items()}
ENV_KEYS = {'STUDIO_DATASET_QUERY_CONNECTION_ID','STUDIO_SQLSERVER_QUERY_GUARD_JAR',
    'STUDIO_DATASET_QUERY_EXECUTION_LOGIN','STUDIO_DATASET_QUERY_SQLSERVER_ENABLED',
    'C1_NATIVE_SQLSERVER_QUERY_TRIAL','STUDIO_HISTORICAL_VALIDATION_LOCAL',
    'C1_STUDIO_NATIVE_SQL_QUERY_PREVIEW','C1_STUDIO_NATIVE_SQL_QUERY_SAVE','CORE_USER_AVATAR_LOCAL'}


def run(args, *, data=None, visible=False):
    return subprocess.run(args,cwd=ROOT,input=data,text=True,check=True,
                          stdout=None if visible else subprocess.PIPE).stdout


def db(sql):
    return run(DOCKER+['exec','-i','postgres-db','sh','-c',
        'PGPASSWORD="$POSTGRES_PASSWORD" psql -qXAt -U "$POSTGRES_USER" -d coreanalytics -v ON_ERROR_STOP=1'], data=sql)


def build(directory, wheel):
    for name, base in BASE.items():
        folder = directory / name
        folder.mkdir()
        recipe = [f'FROM {base}']
        def add(relative, target):
            path=ROOT/relative
            shutil.copy2(path, folder/path.name)
            recipe.append(f'COPY --chmod=644 {path.name} {target}/')
        if name == 'studio-worker':
            if wheel:
                shutil.copy2(wheel, folder / wheel.name)
                recipe += ['COPY *.whl /tmp/', 'RUN python -m pip install --no-index --no-cache-dir /tmp/duckdb-*.whl']
            else:
                recipe.append('RUN python -m pip install --no-cache-dir duckdb==2.0.0')
            for module in ('studio_dispatcher','studio_native_pipeline_dispatcher',
                           'studio_forensic_window_worker','studio_historical_window_query'):
                add('voice-auth-backend/app/services/'+module+'.py','/app/app/services')
            for module in ('historical_window_candidate','historical_window_schedule',
                           'historical_window_artifact','parquet_reader'):
                add('data-studio-worker/reader/'+module+'.py','/app')
            recipe.append('RUN python -c "import duckdb, pyarrow; import app.services.studio_forensic_window_worker"')
        elif name == 'voice-auth':
            add('voice-auth-backend/app/studio_native_runtime.py','/app/app')
            add('voice-auth-backend/app/routes/studio_historical_validation_api.py','/app/app/routes')
            add('voice-auth-backend/app/routes/studio_dataset_refresh_api.py','/app/app/routes')
            add('voice-auth-backend/app/services/studio_historical_validation.py','/app/app/services')
        else:
            dist=ROOT/'voice-dashboard/dist'
            if not any(b'Jadwal Forensics' in p.read_bytes() and b'/refresh-settings' in p.read_bytes() for p in (dist/'assets').glob('*.js')):
                raise RuntimeError('Build with VITE_STUDIO_DATASET_REFRESH=YES_LOCAL_ONLY VITE_STUDIO_FORENSIC_WINDOWS=YES_LOCAL_ONLY bash voice-dashboard/scripts/build-local-postgres.sh')
            shutil.copytree(dist, folder/'dist')
            recipe += ['COPY dist/ /usr/share/nginx/html/']
        (folder/'Dockerfile').write_text('\n'.join(recipe)+'\n')
        run(DOCKER+['build','--platform','linux/amd64','--network','none' if wheel else 'default','-t',IMAGES[name],str(folder)],visible=True)


def apply_local(install):
    cfg = {'services':{}}
    existing = {}
    for name in BASE:
        info = json.loads(run(DOCKER+['inspect','coreanalyticsv2-'+name+'-1']))[0]['Config']
        if info['Image'] not in (BASE[name],IMAGES[name]):
            raise ValueError('Unexpected local base for '+name)
        existing[name]=dict(item.split('=',1) for item in info['Env'])
        if name != 'voice-dashboard':
            host = 'C1_PIPELINE_WORKER_HOST' if name=='studio-worker' else 'CORE_IDENTITY_PG_HOST'
            if existing[name].get(host)!='postgres-db' or existing[name].get('STUDIO_PARQUET_STORAGE')!='local':
                raise ValueError('Local PostgreSQL and storage required')
        env={k:v for k,v in existing[name].items() if k in ENV_KEYS}
        if name!='voice-dashboard':
            env['STUDIO_FORENSIC_WINDOWS']='YES_LOCAL_ONLY'
            env['STUDIO_DATASET_REFRESH']='YES_LOCAL_ONLY'
        cfg['services'][name]={'image':IMAGES[name],'environment':env}
    overlay=ROOT/'.release-backups/forensic-windows-local'
    overlay.mkdir(mode=0o700,exist_ok=True)
    file=overlay/'compose.json'
    file.write_text(json.dumps(cfg))
    file.chmod(0o600)
    cmd=DOCKER+['compose','-p','coreanalyticsv2','--env-file','studio-compose.env','-f','docker-compose.native.yml',
                '-f','.env.voice-dns.yml','-f',str(file)]
    resolved=json.loads(run(cmd+['config','--format','json']))['services']
    for name in BASE:
        values=resolved[name].get('environment') or {}
        changed=[k for k,v in values.items() if k not in ('STUDIO_FORENSIC_WINDOWS','STUDIO_DATASET_REFRESH') and existing[name].get(k)!=v]
        if changed:
            raise ValueError('Different local settings: '+name+' '+','.join(changed))
    if db("SELECT count(*) FROM ca_studio.job_run WHERE run_status IN ('QUEUED','RUNNING')").strip()!='0':
        raise RuntimeError('Worker currently busy')
    if not install:
        print('Local configuration verified')
        return
    migration=(ROOT/'voice-auth-backend/migrations/121_local_forensic_windows.sql').read_text()
    migration+='\n'+(ROOT/'voice-auth-backend/migrations/122_local_dataset_refresh.sql').read_text()
    db("BEGIN; SET LOCAL lock_timeout='3s';\n"+migration+"\nCOMMIT;")
    run(cmd+['up','--pull','never','-d','--no-deps',*BASE],visible=True)


if __name__=='__main__':
    args=argparse.ArgumentParser(description=__doc__)
    args.add_argument('action',choices=['build','check','install'])
    args.add_argument('--wheel',type=Path)
    opts=args.parse_args()
    if (ROOT/'.env.native-mode').read_text().strip()!='STUDIO_COMPOSE_TARGET=1' or run(['docker','context','show']).strip()!='desktop-linux':
        sys.exit('Docker Desktop local mode required')
    if opts.action=='build':
        with tempfile.TemporaryDirectory() as tmp:
            build(Path(tmp),opts.wheel)
    else:
        apply_local(opts.action=='install')
