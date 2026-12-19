"""Build only the two Executive Briefing images on Docker Desktop. No SSH."""
from pathlib import Path
import os
import runpy
import shutil
import subprocess
import tempfile

scripts = Path(__file__).resolve().parent
base = runpy.run_path(str(scripts/'build-production-134-windows.py'))
root, cache, docker = (base[key] for key in ('ROOT','CACHE','docker'))
tools = root/'tools/briefing-sync'


def build(name, directory, *args):
    ref = 'coreanalytics-briefing-' + name + ':build'
    subprocess.run([*base['DOCKER'], 'build','--platform','linux/amd64','--network=none',
                    '--pull=false','--provenance=false','--load','-t',ref,*args,str(directory)],check=True)
    digest = docker('image','inspect','--format','{{.Id}}',ref)
    tag = 'v1.3.4-briefing-' + digest[7:19]
    docker('tag',digest,'coreanalytics-briefing-'+name+':'+tag)
    return f'{name} {tag} {digest}\n'


def build_release():
    if (root/'.env.native-mode').read_text().strip()!='STUDIO_COMPOSE_TARGET=1':
        raise SystemExit('Build hanya di Docker lokal')
    cache.mkdir(exist_ok=True,parents=True)
    api = next(s.split()[2] for s in (scripts/'images-134-windows.lock').read_text().splitlines()
               if s.startswith('studio-api '))
    with tempfile.TemporaryDirectory(dir=cache) as tmp:
        directory = Path(tmp)
        for source in ('sync.py','lasik_public.py','probe.py'):
            shutil.copyfile(tools/source,directory/source)
        shutil.copyfile(tools/'Dockerfile.release',directory/'Dockerfile')
        lock = build('briefing-sync',directory,'--build-arg','BASE='+base['pin'](api[7:]))
    for dist in base['frontend'](briefing=True):
        directory = dist.parent
        bundle = b''.join(p.read_bytes() for p in (dist/'assets').glob('*.js'))
        for marker in ('/briefing-data/idx.json','/briefing-data/lasik.json','Muat dari Daily Tracking',
                       'Pesaing LASIK','Kembali ke briefing','DailyTrackingQuery'):
            if marker.encode() not in bundle:
                raise ValueError('Missing '+marker)
        nginx = (root/'voice-dashboard/nginx.conf').read_text()
        anchor = '    location / {'
        if nginx.count(anchor)!=1:
            raise ValueError('NGINX SPA location changed')
        # Only serve these public documents, never temporary files or SPA fallbacks.
        feeds = ''.join('    location = /briefing-data/'+key+'.json {\n'
                        '        alias /srv/briefing/'+key+'.json;\n'
                        '        disable_symlinks on;\n'
                        '        default_type application/json;\n'
                        '        add_header Cache-Control "no-store" always;\n'
                        '        add_header X-Content-Type-Options nosniff always;\n'
                        '        etag off;\n        if_modified_since off;\n    }\n'
                        for key in ['idx','lasik'])
        (directory/'nginx.conf').write_text(nginx.replace(anchor,feeds+'    location /briefing-data/ { return 404; }\n'+anchor))
        (dist/'coreanalytics-version.txt').write_text('1.3.4\n')
        (directory/'Dockerfile').write_text('FROM '+base['pin'](base['BASES']['voice-dashboard'])+'''
RUN rm -rf /usr/share/nginx/html/assets
COPY --chmod=644 nginx.conf /etc/nginx/conf.d/default.conf
COPY dist/ /usr/share/nginx/html/
RUN nginx -t
''')
        lock += build('voice-dashboard',directory)
    with tempfile.NamedTemporaryFile(mode='w',dir=scripts,delete=False) as f:
        f.write(lock)
    os.replace(f.name,scripts/'images-134-briefing.lock')
    print(lock)


if __name__=='__main__':
    build_release()
