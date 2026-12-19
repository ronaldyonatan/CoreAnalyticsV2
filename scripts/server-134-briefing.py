"""SSH half of the 1.3.4 Executive Briefing release. No database migration."""
import fcntl
import hashlib
import json
import os
from pathlib import Path
import re
import runpy
import shutil
import signal
import subprocess
import sys
import tempfile
import time

STAGE = Path(__file__).resolve().parent
windows = runpy.run_path(str(STAGE/'server-134-windows.py'))
run, compose, require, replace, verify = (windows[k] for k in ('run','compose','require','replace','verify'))
HELPER, PROFILE = windows['HELPER'], windows['PROFILE']
DATA = Path('/var/lib/coreanalytics/briefing')
OVERLAY = Path('docker-compose.briefing.prod.json')
ANCHOR = windows['EXTRA']
EXTRA = ' -f '+str(OVERLAY)
DASH = 'voice-dashboard'
SYNC = 'briefing-sync'
JOBS = (SYNC,'briefing-lasik')
UP = ('up','-d','--pull','never','--no-build','--no-deps')
FILES = ('idx.json','lasik.json')
BASE = windows['BASE']
OLD = BASE+'voice-dashboard:v1.3.4-windows-03a716fdb8fd'
API = BASE+'studio-worker:v1.3.4-windows-81e2d7839ddd'
LIMITS = ['--read-only','--cap-drop=ALL','--security-opt=no-new-privileges:true','--memory=256m','--pids-limit=64']


def locked():
    items = {}
    for line in (STAGE/'images-134-briefing.lock').read_text().splitlines():
        name,tag,digest = line.split()
        require(name in (DASH,SYNC) and name not in items and re.fullmatch('sha256:[a-f0-9]{64}',digest)
                and tag=='v1.3.4-briefing-'+digest[7:19],'Lock Briefing tidak valid')
        repo = DASH if name==DASH else 'studio-worker'
        items[name] = (BASE+repo+':'+tag,digest)
    require(set(items)=={DASH,SYNC},'Lock Briefing tidak lengkap')
    return items


def overlay(refs):
    def mount(target,readonly):
        return {'type':'bind','source':str(DATA),'target':target,'read_only':readonly,
                'bind':{'create_host_path':False}}
    services = {DASH:{'volumes':[mount('/srv/briefing',True)]}}
    for name,script in zip(JOBS,('sync.py','lasik_public.py')):
        services[name] = dict(image=refs[SYNC][0],platform='linux/amd64',command=[script],
            restart='unless-stopped',read_only=True,user='65532:65532',cap_drop=['ALL'],
            security_opt=['no-new-privileges:true'],mem_limit='256m',pids_limit=64,
            volumes=[mount('/out',False)],networks=['briefing-public'],
            logging={'driver':'json-file','options':{'max-size':'5m','max-file':'3'}})
    return json.dumps({'services':services,'networks':{'briefing-public':{}}},indent=2)+'\n'


def active(service):
    ids = compose('ps','-q',service).split()
    require(len(ids)==1,'Perlu satu container aktif untuk '+service)
    ref,ident,state = run('docker','inspect','--format','{{.Config.Image}} {{.Image}} {{.State.Status}}',ids[0]).split()
    require(state=='running' and run('docker','image','inspect','--format','{{.Id}}',ref)==ident,
            'Container atau tag berubah untuk '+service)
    return ref


def inspect_config():
    text = PROFILE.read_text()
    env = dict(line.split('=',1) for line in text.splitlines() if '=' in line and not line.startswith('#'))
    port = int(env.get('CORE_DASHBOARD_PORT') or '18080')
    require(env.get('STUDIO_PARQUET_STORAGE')=='oss' and 0<port<65536,'Periksa profil production')
    require(active('voice-auth')==API,'Perlu API Menu Access 1.3.4 (81e2d7839ddd). Periksa --status.')
    dashboard = active(DASH)
    require(env.get('CORE_VOICE_DASHBOARD_IMAGE')==dashboard,'Tag dashboard dan profil production berbeda')
    return text,HELPER.read_text(),port,dashboard


def candidate(refs, text, helper):
    require(helper.count(ANCHOR)==1 and str(OVERLAY) not in helper and not OVERLAY.exists(),
            'Overlay berbeda dari baseline Menu Access')
    settings = windows['config'](text,{DASH:refs[DASH]})
    updated = helper.replace(ANCHOR,ANCHOR+EXTRA)
    test = json.loads(overlay(refs))
    test['services'][DASH]['image'] = refs[DASH][0]
    path = STAGE/'candidate.json'
    path.write_text(json.dumps(test))
    current = json.loads(compose('config','--format','json'))['services']
    future = json.loads(compose('-f',str(path),'config','--format','json'))['services']
    require(set(future)-set(current)==set(JOBS) and
            all(future[k]==v for k,v in current.items() if k!=DASH) and
            future[DASH]['image']==refs[DASH][0] and
            all(not future[j].get('environment') for j in JOBS),'Lingkup Compose berubah')
    return settings,updated


def web_test(image, data):
    run('docker','run','--rm','--pull=never','--platform','linux/amd64','--network','none',
        '--mount','type=bind,src='+str(data)+',dst=/srv/briefing,readonly',
        '--entrypoint','sh',image,'-ec',(STAGE/'test-134-briefing-nginx.sh').read_text())


def preflight(refs):
    for ref,digest in refs.values():
        verify(ref,digest)
    with tempfile.TemporaryDirectory(dir=STAGE) as folder:
        path = Path(folder)
        os.chown(path,65532,65532)
        os.chmod(path,0o755)
        print('Uji akses publik BEI dan LASIK di container sementara...')
        subprocess.run(['docker','run','--rm','--pull=never','--platform','linux/amd64',
                        *LIMITS,'--mount','type=bind,src='+folder+',dst=/out',refs[SYNC][0],'probe.py'],
                       check=True)
        web_test(refs[DASH][0],path)
        return {key:(path/key).read_text() for key in FILES}


def seed(feeds):
    # Never replace an existing history on a retry or after a rollback.
    require(not DATA.is_symlink(), 'Direktori feed tidak aman')
    if not DATA.exists():
        DATA.mkdir(parents=True)
        os.chown(DATA,65532,65532)
        os.chmod(DATA,0o755)
    require(DATA.stat().st_uid==65532 and (DATA.stat().st_mode & 0o777)==0o755,
            'Periksa pemilik dan izin direktori feed')
    for key,content in feeds.items():
        path = DATA/key
        require(not path.is_symlink(),'Periksa symlink feed')
        if path.exists():
            require(path.is_file() and json.loads(path.read_text()).get('schema')==1,'Feed lama tidak valid')
            continue
        with tempfile.NamedTemporaryFile(mode='w',dir=DATA,delete=False) as temp:
            temp.write(content)
            os.fchmod(temp.fileno(),0o644)
            os.fchown(temp.fileno(),65532,65532)
        os.replace(temp.name,path)


def healthy(port, refs=None, previous=None):
    url = 'http://127.0.0.1:'+str(port)
    for _ in range(90 if previous else 25):
        try:
            def get(path):
                return run('curl','--max-time','4','-fs',url+path)
            ok = get('/coreanalytics-version.txt')=='1.3.4' and 'id="root"' in get('/')
            ok = ok and run('curl','--max-time','4','-s','-o','/dev/null','-w','%{http_code}',
                            url+'/voice-api/api/enterprise-architecture/access')=='401'
            if refs:
                for key in FILES:
                    data = json.loads(get('/briefing-data/'+key))
                    ok = ok and data['schema']==1 and bool(data['checkedAt'])
                    if previous:
                        ok = ok and previous[key]!=data['checkedAt']
                    if key=='idx.json':
                        ok = ok and 'JECX' in data['reports']
                        if previous:
                            ok = ok and data['checks']['JECX']!='error'
                    else:
                        ok = ok and len(data['sources'])>0
                        if previous:
                            ok = ok and any(source['pages'] for source in data['sources'])
            if ok:
                require(active(DASH)==(refs[DASH][0] if refs else OLD),'Image dashboard salah')
                if refs:
                    for job in JOBS:
                        require(active(job)==refs[SYNC][0], 'Image worker salah')
                        if previous:
                            cid = compose('ps','-q',job)
                            require(run('docker','inspect','--format','{{.RestartCount}}',cid)=='0','Worker restart '+job)
                return
        except (subprocess.CalledProcessError,ValueError,KeyError):
            pass
        time.sleep(2)
    raise SystemExit('Verifikasi HTTP, feed atau API gagal')


def restore(backup,port):
    print('Memulihkan dashboard Menu Access dari',backup)
    # Keep the feed directory for future releases. Never remove unrelated services.
    if EXTRA in HELPER.read_text():
        compose('rm','-s','-f',*JOBS)
    for path in (PROFILE,HELPER):
        replace(path,(backup/path.name).read_text())
    if OVERLAY.exists():
        OVERLAY.unlink()
    compose('config','--quiet')
    compose(*UP,DASH)
    healthy(port)
    print('Rollback Executive Briefing berhasil.')


def signature(text):
    return hashlib.sha256(text.encode()).hexdigest()


def switch(refs, old, new, feeds):
    text,helper,port,_ = old
    settings,updated = new
    seed(feeds)
    previous = {k:json.loads((DATA/k).read_text())['checkedAt'] for k in FILES}
    backup = Path(tempfile.mkdtemp(prefix='/root/coreanalytics-rollback-134briefing.'))
    print('Cadangan konfigurasi',backup)
    for path in (PROFILE,HELPER):
        shutil.copy2(path,backup/path.name)
    (backup/'after.json').write_text(json.dumps([signature(s) for s in new]))
    try:
        replace(OVERLAY,overlay(refs))
        replace(PROFILE,settings)
        replace(HELPER,updated)
        compose('config','--quiet')
        compose(*UP,*JOBS)
        compose(*UP,DASH)
        print('Menunggu kedua worker menerbitkan data baru dan memeriksa API...')
        healthy(port,refs,previous)
    except BaseException:
        restore(backup,port)
        raise
    print('Deploy Executive Briefing 1.3.4 berhasil. Dashboard, sesi API, dua worker dan kedua feed terverifikasi.')
    print('Rollback dari Mac: bash scripts/deploy-production-134-briefing.sh --rollback '+str(backup))


def main(mode,backup=None):
    require(mode in ('--preflight','--deploy','--status','--rollback'),'Mode tidak valid')
    require(Path('.env.native-mode').read_text().strip()=='STUDIO_COMPOSE_TARGET=2','Target bukan production')
    refs = locked()
    if mode=='--status':
        jobs = JOBS if EXTRA in HELPER.read_text() else ()
        print(compose('ps',DASH,'voice-auth',*jobs))
        if jobs:
            _,_,port,_ = inspect_config()
            healthy(port,refs)
            for name in FILES:
                feed=json.loads((DATA/name).read_text())
                print(name,feed['checkedAt'],feed.get('checks') or {s['provider']:s['status'] for s in feed['sources']})
        return
    old = inspect_config()
    text,helper,port,active_ref = old
    if active_ref==refs[DASH][0]:
        require(EXTRA in helper and OVERLAY.read_text()==overlay(refs),'Periksa overlay Briefing')
        if mode=='--rollback':
            require(backup and re.fullmatch(r'/root/coreanalytics-rollback-134briefing\.[a-zA-Z0-9_-]+',backup),
                    'Lokasi rollback salah')
            saved = Path(backup)
            require(not saved.is_symlink() and saved.stat().st_uid==0 and
                    json.loads((saved/'after.json').read_text())==[signature(text),signature(helper)] and
                    (saved/PROFILE.name).read_text()==windows['config'](text,{DASH:(OLD,None)}) and
                    (saved/HELPER.name).read_text()==helper.replace(EXTRA,''),'Konfigurasi berubah sejak deploy')
            run('docker','image','inspect','--format','{{.Id}}',OLD)
            restore(saved,port)
            return
        healthy(port,refs)
        print('Executive Briefing sudah aktif dan sehat. Tidak ada perubahan.')
        return
    require(mode!='--rollback' and active_ref==OLD,'Perlu dashboard Menu Access 1.3.4 (03a716fdb8fd). Periksa --status.')
    new = candidate(refs,text,helper)
    healthy(port)
    feeds = preflight(refs)
    if mode=='--preflight':
        print('Preflight Executive Briefing lulus. Layanan aktif belum diubah.')
        return
    for ref,digest in refs.values():
        subprocess.run(['docker','push',ref],check=True)
        subprocess.run(['docker','pull','--platform','linux/amd64',ref],check=True)
        verify(ref,digest)
    require(old==inspect_config() and new==candidate(refs,text,helper),'Baseline berubah selama preflight')
    switch(refs,old,new,feeds)


if __name__=='__main__':
    require(re.fullmatch(r'/tmp/cabrief134\.[a-zA-Z0-9]+',str(STAGE)),'Direktori rilis salah')
    os.umask(0o077)
    os.chdir('/root/project/coreanalytics')
    def interrupted(*_):
        raise SystemExit('Eksekusi terputus')
    for sig in (signal.SIGHUP,signal.SIGTERM):
        signal.signal(sig,interrupted)
    with open('/run/lock/coreanalytics-131.lock','w') as lock:
        fcntl.flock(lock,fcntl.LOCK_EX|fcntl.LOCK_NB)
        main(*sys.argv[1:])
