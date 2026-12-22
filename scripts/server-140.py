"""Native OSS deployment from the pinned 1.3.4 Briefing release."""
import fcntl
import getpass
import json
import os
from pathlib import Path
import re
import runpy
import shutil
import signal
import sys
import tempfile
import time

HERE = Path(__file__).resolve().parent
old = runpy.run_path(str(HERE/'server-134-windows.py'))
compose, run, require, replace = (old[k] for k in ('compose','run','require','replace'))
profile, helper = old['PROFILE'],old['HELPER']
overlay = Path('docker-compose.140.prod.yml')
anchor = '-f docker-compose.briefing.prod.json'
services = dict(old['SERVICES'])
added = {'dataset-health-worker':'parquet-reader', 'data-alert-worker':'studio-api'}
all_services = {**services,**added}
up = ('up','-d','--no-deps','--pull','never','--no-build')


def locked():
    refs = {}
    for line in (HERE/'images-140.lock').read_text().splitlines():
        name,tag,digest = line.split()
        require(name in old['KEYS'] and name not in refs and re.fullmatch('sha256:[0-9a-f]{64}',digest)
                and tag=='v1.4.0-native-'+digest[7:19], 'Invalid release lock')
        refs[name] = (old['repo_path'](name)+tag,digest)
    require(set(refs)==set(old['KEYS']), 'Incomplete release lock')
    return refs


def active(service):
    ids=compose('ps','-q',service).split()
    require(len(ids)==1,'Check running service '+service)
    ref,ident,state=run('docker','inspect','--format','{{.Config.Image}} {{.Image}} {{.State.Status}}',ids[0]).split()
    require(state=='running' and run('docker','image','inspect','--format','{{.Id}}',ref)==ident,
            'Check running image '+service)
    return ref,ident


def baseline():
    refs={}
    for f in ('images-134-windows.lock','images-134-briefing.lock'):
        for line in (HERE/f).read_text().splitlines():
            repo,tag,digest=line.split()
            if repo in old['KEYS']:
                refs[repo]=(old['repo_path'](repo)+tag,digest)
    return refs


def verify_current(refs):
    for service,repo in services.items():
        actual,_=active(service)
        require(actual==refs[repo][0], 'Unexpected image for '+service)
    return {repo:old['verify'](*pair) for repo,pair in refs.items()}


def preflight(refs):
    # Validate new services with the same overlay used at runtime. Make no
    # persistent configuration changes and do not start background jobs.
    candidate = HERE/'candidate.json'
    candidate.write_text(json.dumps({'services':{s:{'image':refs[k][0]} for s,k in all_services.items()}}))
    flags=['-f',str(HERE/overlay),'-f',str(candidate)]
    future=json.loads(compose(*flags,'config','--format','json'))['services']
    current=json.loads(compose('config','--format','json'))['services']
    require(set(future)-set(current)==set(added),'Unexpected service changes')
    for s,k in all_services.items():
        require(future[s]['image']==refs[k][0], 'Wrong image '+s)
    for s in set(current)-set(services):
        require(current[s]==future[s],'Unrelated service change '+s)
    api=future['voice-auth']['environment']
    require(api.get('STUDIO_PARQUET_READER_URL')=='http://parquet-reader:8090'
            and api.get('STUDIO_PARQUET_ALLOW_HTTP')=='true'
            and not api.get('CORE_LOCAL_ORGANIZATIONS') and not api.get('CORE_LOCAL_STUDIO_BRIDGE')
            and not future['data-alert-worker']['environment'].get('CORE_LOCAL_QUOTA_ALERTS'),
            'Review native production profile')
    probe=(HERE/'probe-134-windows.py').read_text()
    for service in ('voice-auth','studio-worker','historical-validation-worker','dataset-health-worker','data-alert-worker'):
        args=([service,'python','-'] if service=='studio-worker' else ['--entrypoint','python',service,'-'])
        output=compose(*flags,'run','--rm','--no-deps','-T','--pull','never',*args,data=probe)
        require('PASS '+service+' TLS, pool ' in output, 'Probe failed for '+service)
        print(output.splitlines()[-1])


def check_web(port):
    url='http://127.0.0.1:'+str(port)
    for key in ('lasik','idx'):
        result=json.loads(run('curl','-fsS','--max-time','8',url+'/briefing-data/'+key+'.json'))
        require(result.get('schema')==1,'Briefing data unavailable')
    require(run('curl','-sS','--max-time','6','-o','/dev/null','-w','%{http_code}',
                url+'/voice-api/api/studio/notifications')=='401','Check alerts authentication')


def validate_backup(folder):
    require(re.fullmatch(r'/root/coreanalytics-rollback-140\.[a-zA-Z0-9_-]+',str(folder))
            and not folder.is_symlink() and folder.stat().st_uid==0, 'Invalid backup path')
    for path in (profile,helper):
        require((folder/path.name).is_file(),'Missing backup')
    require((folder/'before.json').is_file(), 'Missing backup manifest')


def restore(folder,port):
    validate_backup(folder)
    if str(overlay) in helper.read_text():
        compose('stop','-t','60',*added)
        compose('rm','-f',*added)
    for path in (profile,helper):
        replace(path,(folder/path.name).read_text())
    if overlay.exists():
        overlay.rename(folder/'inactive-140.yml')
    since=time.time()
    compose(*up,*services)
    before=json.loads((folder/'before.json').read_text())
    old['healthy'](port, before, since-180)
    print('Aplikasi kembali ke 1.3.4. Migrasi yang sudah commit tetap tersimpan.')


def main(mode,backup=None):
    require(mode in ('--status','--preflight','--deploy','--rollback'), 'Invalid mode')
    require(Path('.env.native-mode').read_text().strip()=='STUDIO_COMPOSE_TARGET=2', 'Not production')
    refs=locked()
    text=profile.read_text()
    env=dict(line.split('=',1) for line in text.splitlines() if '=' in line and not line.startswith('#'))
    require(env.get('STUDIO_PARQUET_STORAGE')=='oss','Expected OSS')
    port=int(env.get('CORE_DASHBOARD_PORT') or '18080')
    require(0<port<65536,'Invalid dashboard port')
    helper_text=helper.read_text()
    if mode=='--status':
        for s in (all_services if str(overlay) in helper_text else services):
            print(s,active(s)[0].split(':')[-1])
        print('Dashboard',run('curl','-fsS','--max-time','5',f'http://127.0.0.1:{port}/coreanalytics-version.txt'))
        return
    if mode=='--rollback':
        verify_current(refs)
        restore(Path(backup),port)
        return
    require(helper_text.count(anchor)==1 and str(overlay) not in helper_text and not overlay.exists(),
            'Expected 1.3.4 Briefing, check --status')
    before=verify_current(baseline())
    expected={k:old['verify'](*v) for k,v in refs.items()}
    preflight(refs)
    require(sys.stdin.isatty(), 'Gunakan Terminal Mac interaktif untuk autentikasi PostgreSQL')
    password=getpass.getpass('Password PostgreSQL jecisuser: ')
    require(password and '\n' not in password and '\r' not in password,'Invalid password')
    old['migrate'](env,'jecisuser',password,commit=False)
    if mode=='--preflight':
        print('Preflight 1.4.0 lulus. Transaksi dibatalkan dan layanan tetap berjalan.')
        return
    require(profile.read_text()==text and helper.read_text()==helper_text,'Configuration changed')
    folder=Path(tempfile.mkdtemp(prefix='/root/coreanalytics-rollback-140.'))
    print('Cadangan konfigurasi',folder)
    for path in (profile,helper):
        shutil.copy2(path,folder/path.name)
    (folder/'before.json').write_text(json.dumps({s:before[k] for s,k in services.items()}))
    settings=old['config'](text,refs)
    # Stop new submissions and recheck active jobs and leases under SQL locks.
    try:
        compose('stop','-t','60','studio-scheduler','voice-auth')
        old['migrate'](env,'jecisuser',password,commit=True)
    except BaseException:
        compose('start','voice-auth','studio-scheduler')
        raise
    try:
        replace(overlay,(HERE/overlay).read_text())
        replace(profile,settings)
        replace(helper,helper_text.replace(anchor,anchor+' -f '+str(overlay)))
        compose('config','--quiet')
        since=time.time()
        candidate=json.loads(compose('config','--format','json'))['services']
        require(all(candidate[s]['image']==refs[k][0] for s,k in all_services.items()),'Wrong active Compose images')
        compose(*up,*(s for s in services if s!='studio-scheduler'))
        old['healthy'](port,{s:expected[k] for s,k in services.items() if s!='studio-scheduler'},since,version='1.4.0')
        check_web(port)
        compose(*up,*added,'studio-scheduler')
        time.sleep(10)
        old['healthy'](port,{s:expected[k] for s,k in all_services.items()},since,version='1.4.0')
    except BaseException:
        print('Validasi gagal. Memulihkan konfigurasi dan image sebelumnya.',file=sys.stderr)
        restore(folder,port)
        raise
    print('Rilis native 1.4.0 aktif. Layanan, API, dan feed Executive Briefing terverifikasi.')


if __name__=='__main__':
    require(re.fullmatch(r'/tmp/ca140\.[a-zA-Z0-9]+',str(HERE)), 'Invalid staging folder')
    os.umask(0o077)
    os.chdir('/root/project/coreanalytics')
    def interrupt(*_):
        raise SystemExit('Interrupted')
    for sig in (signal.SIGHUP,signal.SIGTERM):
        signal.signal(sig,interrupt)
    with open('/run/lock/coreanalytics-131.lock','w') as lock:
        fcntl.flock(lock,fcntl.LOCK_EX|fcntl.LOCK_NB)
        main(*sys.argv[1:])
