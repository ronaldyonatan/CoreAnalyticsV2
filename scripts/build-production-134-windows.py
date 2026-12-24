"""Build pinned amd64 images in Docker Desktop. No network or production deployment."""
import hashlib
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile

ROOT = Path(__file__).resolve().parents[1]
CACHE = ROOT / '.release-backups/134-windows'
DOCKER = ['docker', '--context', 'desktop-linux']
BASES = {
    'studio-worker': 'bb13bb7767203fd6193640a5d02058db8e046d9e153cd3779b925f17fb9d7114',
    'studio-api': 'b965ed2d2308a345584d3077e860f61b81dc950c25d9ab63a4a6b66fe48e3a60',
    'parquet-reader': 'c27cd0d096a7f83b54357d927056886f3313667c9bc8a6ca5644fe2d0ae47a84',
    'voice-dashboard': '8941f68ebb90577cdccb5bf5f48068b207bf5995bef3d70743ea079cb72477fd',
}
DUCK = 'f1af82dcd951d57681e559476d4a9d33c4610989ab29e1da93eaa9ba3c8d8c73'
APP = ROOT/'voice-auth-backend/app'
READER = ROOT/'data-studio-worker/reader'
WHEEL = ROOT/'.release-backups/pg-pool-local/psycopg_pool-3.3.0-py3-none-any.whl'
CONNECTION = '6bb05c60-e7f3-46c1-8a94-3dca2afc8e68'


def docker(*args):
    return subprocess.check_output([*DOCKER, *args], text=True, cwd=ROOT).strip()


def pin(digest):
    name = 'coreanalytics-build-base:' + digest[:12]
    docker('tag', 'sha256:' + digest, name)
    if docker('image', 'inspect', '--format', '{{.Id}} {{.Os}}/{{.Architecture}}', name) != 'sha256:' + digest + ' linux/amd64':
        raise ValueError('Base image mismatch')
    return name


def frontend(*, briefing=False, studio_release=False, registry=False, tenant=False):
    flags = ['CONNECTIONS_TRIAL','PIPELINE_DRAFTS','PIPELINE_RUNTIME','PIPELINE_DIRECT','SCHEDULER',
             'CHARTS','DASHBOARD_DRAFTS','SQL_QUERY_PREVIEW','SQL_QUERY_SAVE']
    env = {k:v for k,v in os.environ.items() if not k.startswith('VITE_')}
    if tenant:
        env['VITE_NATIVE_TENANT']='nitrasanata-dharma'
    if registry:
        env['VITE_NATIVE_REGISTRY']='enabled'
    if studio_release:
        env.update(VITE_STUDIO_HEALTH_CENTER='YES_LOCAL_ONLY', VITE_STUDIO_ANALYZE='YES_LOCAL_ONLY',
                   VITE_STUDIO_PRESENTATION_DESIGNER='YES_LOCAL_ONLY', VITE_STUDIO_LINEAGE='YES_LOCAL_ONLY',
                   VITE_DATA_ALERTS='YES_LOCAL_ONLY', VITE_LOCAL_ORGANIZATIONS='disabled', VITE_SIGNUP_PREVIEW='disabled')
    if briefing:
        env['VITE_BRIEFING_DATA'] = 'enabled'
    env.update({'VITE_STUDIO_NATIVE_'+k:'YES_LOCAL_ONLY' for k in flags})
    env.update(VITE_STUDIO_NATIVE_SQL_QUERY_CONNECTION_ID=CONNECTION, VITE_STUDIO_PROVIDER='postgres',
               VITE_STUDIO_HISTORICAL_VALIDATION='oss', VITE_STUDIO_DATASET_REFRESH='YES_LOCAL_ONLY',
               VITE_STUDIO_FORENSIC_WINDOWS='YES_LOCAL_ONLY')
    with tempfile.TemporaryDirectory(dir=CACHE) as temp:
        dist = Path(temp)/'dist'
        subprocess.run(['npm','run','build','--','--outDir', str(dist)], env=env, cwd=ROOT/'voice-dashboard',check=True)
        bundle = b''.join(p.read_bytes() for p in (dist/'assets').glob('*.js'))
        for marker in [CONNECTION.encode(), b'/refresh-settings', b'Jadwal Forensics', b'/sql-query-preview',
                       b'Layanan pembuatan grup', b'ea_project_management', b'studio_designer']:
            if marker not in bundle:
                raise ValueError('Missing frontend feature ' + marker.decode())
        yield dist


def build(repo, folder):
    lines = []
    if repo == 'studio-worker':
        lines.append('FROM '+pin(DUCK)+' AS analytics')
    lines.append('FROM '+pin(BASES[repo]))
    def add(path, target):
        shutil.copyfile(path,folder/path.name)
        lines.append('COPY --chmod=644 '+path.name+' '+target+'/')
    if repo == 'voice-dashboard':
        for dist in frontend():
            shutil.copytree(dist, folder/'dist')
        add(ROOT/'voice-dashboard/nginx.conf','/tmp')
        lines += ['RUN rm -rf /usr/share/nginx/html/assets && cp /tmp/nginx.conf /etc/nginx/conf.d/default.conf',
                  'COPY dist/ /usr/share/nginx/html/', 'RUN echo 1.3.4 > /usr/share/nginx/html/coreanalytics-version.txt']
    else:
        if hashlib.sha256(WHEEL.read_bytes()).hexdigest() != '2e44329155c410b5e8666372db44276a8b1ebd8c90f1c3026ebba40d4bc81063':
            raise ValueError('Unexpected psycopg_pool wheel')
        add(WHEEL,'/tmp')
        lines.append('RUN python -m pip install --no-cache-dir --no-index /tmp/psycopg_pool-*.whl')
        add(APP/'services/core_pg_pool.py','/opt/reader' if repo=='parquet-reader' else '/app/app/services')
    if repo == 'studio-api':
        add(READER/'oss_parquet_storage.py','/app')
        # Retain the production SQL Server and avatar handlers already in this base.
        add(APP/'studio_native_runtime.py','/app/app')
        # Replace only the permission check in the production connector. Its SQL
        # Server restrictions are intentionally different from the local trial.
        connector = 'c1_studio_native_connections_api.py'
        live = docker('run','--rm','--pull=never','--network','none','--platform','linux/amd64',
                      '--entrypoint','cat','sha256:'+BASES[repo],'/app/app/routes/'+connector)
        local = (APP/'routes'/connector).read_text()
        def principal(source):
            return source[source.index('def _principal():'):source.index('def call(actor,')]
        if 'CORE_SQL_QUERY_PRODUCTION' not in live or 'studio_request_allowed' not in principal(local):
            raise ValueError('Missing connector access guard')
        (folder/connector).write_text(live.replace(principal(live), principal(local))+'\n')
        lines.append('COPY --chmod=644 '+connector+' /app/app/routes/')
        add(APP/'services/studio_menu_access.py','/app/app/services')
        for module in ('enterprise_architecture_api','c1_studio_native_preview_api',
                       'studio_historical_validation_api','studio_dataset_refresh_api','management_api'):
            add(APP/('routes/'+module+'.py'),'/app/app/routes')
        for module in ('identity_pg_connection','identity_pg_repository','management_pg_read_repository',
                       'studio_dashboard_designer','studio_historical_validation','studio_chart_panels',
                       'studio_chart_query','studio_chart_parquet'):
            add(APP/('services/'+module+'.py'),'/app/app/services')
        lines.append('RUN CORE_API_URL=https://fixture.invalid BEAM_X_CONNECTION=fixture BEAM_X_TOKEN=fixture python -c "from app.routes import studio_dataset_refresh_api,user_appearance_api; import psycopg_pool"')
    if repo == 'studio-worker':
        add(READER/'oss_parquet_storage.py','/app')
        add(READER/'oss_parquet_storage.py','/opt/studio-worker')
        add(READER.parent/'app/batch_storage.py','/opt/studio-worker/app')
        site = '/usr/local/lib/python3.11/site-packages/'
        for part in ('duckdb','_duckdb.cpython-311-x86_64-linux-gnu.so','duckdb-2.0.0.dist-info'):
            lines.append('COPY --from=analytics '+site+part+' '+site+part)
        for module in ('studio_dispatcher','studio_forensic_window_worker','studio_historical_window_query',
                       'studio_native_pipeline_dispatcher','studio_native_pipeline_worker_main','studio_native_scheduler_worker'):
            add(APP/('services/'+module+'.py'),'/app/app/services')
        for module in ('historical_window_candidate','historical_window_schedule','historical_window_artifact','parquet_reader'):
            add(READER/(module+'.py'),'/app')
        lines.append('RUN python -c "import duckdb, psycopg_pool, app.services.studio_forensic_window_worker; assert duckdb.__version__==\'2.0.0\'"')
    if repo == 'parquet-reader':
        for module in ('historical_validation_main','historical_validation_worker','historical_validation_store',
                       'oss_parquet_storage','historical_diff','historical_review_artifact','chart_panels','chart_aggregate_duckdb',
                       'historical_window_candidate','historical_window_schedule','historical_window_artifact'):
            add(READER/(module+'.py'),'/opt/reader')
        lines.append('RUN python -c "import core_pg_pool, historical_validation_main, server, psycopg_pool"')
    if repo != 'voice-dashboard':
        lines.append('RUN python -c "from oss_parquet_storage import finish_activation, OssStorage; import alibabacloud_oss_v2, alibabacloud_credentials; assert OssStorage.promote_candidate"')
    (folder/'Dockerfile').write_text('\n'.join(lines)+'\n')
    name='coreanalytics-windows-'+repo+':build'
    subprocess.run([*DOCKER,'build','--pull=false','--platform','linux/amd64','--network','none','--provenance=false',
                    '--load','-t',name,str(folder)],cwd=ROOT,check=True)
    digest=docker('image','inspect','--format','{{.Id}}',name)
    return repo+' v1.3.4-windows-'+digest[7:19]+' '+digest+'\n'


if __name__=='__main__':
    if sys.argv[1:] not in ([], ['--reuse-dashboard']) or (ROOT/'.env.native-mode').read_text().strip() != 'STUDIO_COMPOSE_TARGET=1':
        raise SystemExit('Gunakan Docker lokal. Opsi tersedia --reuse-dashboard')
    CACHE.mkdir(parents=True,exist_ok=True)
    path = ROOT/'scripts/images-134-windows.lock'
    lock = ''
    for repo in BASES:
        if repo=='voice-dashboard' and '--reuse-dashboard' in sys.argv:
            previous, = (line for line in path.read_text().splitlines() if line.startswith(repo+' '))
            digest = previous.split()[2]
            if docker('image','inspect','--format','{{.Id}} {{.Os}}/{{.Architecture}}',
                      'coreanalytics-windows-voice-dashboard:candidate') != digest+' linux/amd64':
                raise ValueError('Dashboard digest mismatch')
            lock += previous+'\n'
            continue
        with tempfile.TemporaryDirectory(dir=CACHE) as temp:
            lock += build(repo, Path(temp))
    for line in lock.splitlines():
        repo, _, digest = line.split()
        docker('tag',digest,'coreanalytics-windows-'+repo+':candidate')
    with tempfile.NamedTemporaryFile(mode='w',dir=path.parent,delete=False) as tmp:
        tmp.write(lock)
    os.replace(tmp.name,path)
    print(lock)
