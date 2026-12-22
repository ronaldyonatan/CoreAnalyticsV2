"""Build native 1.4 images offline, based on verified production 1.3.4 layers."""
from pathlib import Path
import os
import runpy
import shutil
import subprocess
import sys
import tempfile

scripts = Path(__file__).resolve().parent
base = runpy.run_path(str(scripts/'build-production-134-windows.py'))
root, cache, docker = (base[key] for key in ('ROOT','CACHE','docker'))
api, reader = base['APP'], base['READER']
previous = {}
for release in ('windows','briefing'):
    for line in (scripts/f'images-134-{release}.lock').read_text().splitlines():
        name, _, digest = line.split()
        previous[name] = digest[7:]


def build(name, directory, lines):
    parent = 'FROM '+base['pin'](previous[name])
    # The legacy API is close to Docker's layer limit. Consolidate the overlay
    # before applying it so a running container still has a writable layer.
    if name == 'voice-dashboard':
        dockerfile = [parent, *lines]
    else:
        assert lines[-1].startswith('RUN ') and all(x.startswith('COPY ') for x in lines[:-1])
        dockerfile = ['FROM scratch AS patch', *lines[:-1], parent, 'COPY --from=patch / /', lines[-1]]
    (directory/'Dockerfile').write_text('\n'.join(dockerfile)+'\n')
    ref = 'coreanalytics-140-' + name
    subprocess.run([*base['DOCKER'],'build','--platform','linux/amd64','--network=none',
                    '--pull=false','--provenance=false','--load','-t',ref+':build',str(directory)],check=True)
    digest = docker('image','inspect','--format','{{.Id}}',ref+':build')
    tag = 'v1.4.0-native-' + digest[7:19]
    docker('tag', digest, ref+':'+tag)
    return f'{name} {tag} {digest}\n'


def dashboard():
    for dist in base['frontend'](briefing=True,studio_release=True):
        bundle = b''.join(p.read_bytes() for p in (dist/'assets').glob('*.js'))
        for marker in ('/briefing-data/idx.json','/briefing-data/lasik.json','Dari pemeriksaan data hingga presentasi',
                       'From data checks to presentations','1.3.4','1.4.0','Presentation Designer',
                       'Data Health','Lineage','Analyze'):
            if marker.encode() not in bundle:
                raise ValueError('Missing '+marker)
        (dist/'coreanalytics-version.txt').write_text('1.4.0\n')
        # Keep the exact production NGINX locations for public financial feeds.
        return build('voice-dashboard', dist.parent, [
            'RUN rm -rf /usr/share/nginx/html/assets',
            'COPY dist/ /usr/share/nginx/html/', 'RUN nginx -t'])


def main():
    if (root/'.env.native-mode').read_text().strip()!='STUDIO_COMPOSE_TARGET=1':
        raise SystemExit('Gunakan Docker Desktop lokal')
    cache.mkdir(parents=True,exist_ok=True)
    if sys.argv[1:]==['--dashboard']:
        (cache/'dashboard-140.lock').write_text(dashboard())
        return
    lock = (cache/'dashboard-140.lock').read_text() if sys.argv[1:]==['--reuse-dashboard'] else dashboard()
    for name in ('studio-api','parquet-reader','studio-worker'):
        with tempfile.TemporaryDirectory(dir=cache) as tmp:
            lock += backend(name, Path(tmp))
    with tempfile.NamedTemporaryFile(mode='w',dir=scripts,delete=False) as f:
        f.write(lock)
    os.replace(f.name,scripts/'images-140.lock')
    print(lock)


def backend(name, directory):
    lines = []
    def add(path, target):
        shutil.copyfile(path, directory/path.name)
        lines.append('COPY --chmod=644 '+path.name+' '+target+'/')
    if name=='studio-api':
        add(api/'studio_native_runtime.py','/app/app')
        # Only incorporate the transfer-directory change. Retain the production
        # SQL allowlist, metadata checks, and server-side preview/save restrictions.
        connector = 'c1_studio_native_connections_api.py'
        live = docker('run','--rm','--pull=never','--network','none','--platform','linux/amd64',
                      '--entrypoint','cat','sha256:'+previous[name],'/app/app/routes/'+connector)
        source = (api/'routes'/connector).read_text()
        def sharing(text):
            start = text.index('def source_sharing(')
            return text[start:text.index('\n@', start)]
        if 'CORE_SQL_QUERY_PRODUCTION' not in live or 'purpose' not in sharing(source):
            raise ValueError('Invalid connection source')
        (directory/connector).write_text(live.replace(sharing(live),sharing(source))+'\n')
        lines.append('COPY --chmod=644 '+connector+' /app/app/routes/')
        for module in ('c1_studio_native_access_api','enterprise_architecture_api',
                       'studio_dataset_refresh_api','data_notifications_api'):
            add(api/'routes'/(module+'.py'),'/app/app/routes')
        for module in ('core_pg_pool','studio_menu_access','studio_dashboard_designer','presentation_designer',
                       'studio_native_sqlserver_preview','studio_native_sqlserver_preview_runner','dataset_analyze',
                       'saved_analysis','studio_lineage','data_notifications','notification_card'):
            add(api/'services'/(module+'.py'),'/app/app/services')
        shutil.copyfile(root/'voice-dashboard/img/logo.png',directory/'notification-logo.png')
        lines += ['COPY --chmod=644 notification-logo.png /app/app/services/',
                  '''RUN CORE_API_URL=https://fixture.invalid BEAM_X_CONNECTION=fixture BEAM_X_TOKEN=fixture python -B -c "from app.routes import studio_dataset_refresh_api, data_notifications_api, enterprise_architecture_api, c1_studio_native_connections_api; from app.services import studio_lineage, saved_analysis, data_notifications, studio_native_sqlserver_preview"''']
    elif name=='studio-worker':
        for module in ('batch_sources','batch_progress'):
            add(reader.parent/'app'/(module+'.py'),'/opt/studio-worker/app')
        add(api/'services/studio_native_query_policy.py','/opt/studio-worker/app')
        lines.append('RUN python -m py_compile /opt/studio-worker/app/batch_sources.py /opt/studio-worker/app/studio_native_query_policy.py')
    elif name=='parquet-reader':
        for module in ('server','dataset_analyze','dataset_health_worker','health_duplicates'):
            add(reader/(module+'.py'),'/opt/reader')
        add(api/'services/core_pg_pool.py','/opt/reader')
        lines.append('RUN python3 -B -c "import server, dataset_analyze, dataset_health_worker, health_duplicates, core_pg_pool"')
    return build(name, directory, lines)


if __name__=='__main__':
    main()
