"""One dedicated PT on the native 1.4 SQL patch. No native DB writes or container restarts."""
import fcntl
from hashlib import sha256
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import time
import uuid
from runtime import HERE, Instance, PG, LOCK, REPOS, run, require

BASE = Path('/root/coreanalytics-nd')
SERVICE = Instance(BASE/'state')
ROOT = Path('/root/project/coreanalytics')
HELPER = ROOT/'scripts/compose-native.sh'
OVERLAY = BASE/'dashboard.json'
BACKUP = BASE/'original'
HTML = '/usr/share/nginx/html'
CONF = '/etc/nginx/conf.d/default.conf'
MARKER = BASE/'active'
ANCHOR = '-f docker-compose.140.prod.yml'
PORT = 'http://127.0.0.1:18080'
HOST = 'coreanalytics.jec.co.id'
ADMIN = b"""
from app.services.identity_pg_connection import identity_connect
with identity_connect(application_name='nd_readiness') as db:
    db.execute('SET TRANSACTION READ ONLY')
    if db.execute("SELECT to_regclass('ca_saas.organization')").fetchone()[0]:
        raise RuntimeError('Unexpected native tenant registry')
    rows=db.execute('''SELECT u.user_id FROM ca_identity.user_account u
        JOIN ca_identity.user_group_member ug ON ug.user_id=u.user_id
        JOIN ca_identity.user_group g ON g.group_id=ug.group_id
        JOIN ca_identity.group_menu_access gm ON gm.group_id=g.group_id
        JOIN ca_identity.menu m ON m.menu_id=gm.menu_id
        WHERE lower(u.username)='ronald' AND u.is_active AND NOT u.is_locked AND g.is_active
        AND g.group_code='ADMIN' AND m.is_active AND gm.can_view
        AND (m.menu_code='USER_MANAGEMENT' OR (m.menu_code='GROUP_MANAGEMENT' AND gm.can_edit))
        GROUP BY u.user_id HAVING count(DISTINCT m.menu_code)=2''').fetchall()
    if len(rows)!=1: raise RuntimeError('Expected one active administrator')
    print(rows[0][0])
"""


def docker(*args, **kwargs):
    return run('docker',*args,**kwargs)


def atomic(file, content):
    tmp = file.with_name(file.name+'.nd-tmp')
    tmp.write_text(content)
    tmp.chmod(file.stat().st_mode & 0o777 if file.exists() else 0o600)
    tmp.replace(file)


def native(*args):
    return run('bash',HELPER,*args)


def baseline():
    rows = docker('ps','--filter','label=com.docker.compose.project=coreanalytics-native',
                  '--format','{{.Names}} {{.ID}}').splitlines()
    return dict(row.split() for row in rows)


def status(path, code):
    result=run('curl','--max-time','8','-sS','-o','/dev/null','-w','%{http_code}',
               '-H','Host: '+HOST,'-H','X-Core-Organization: nitrasanata-dharma',PORT+path)
    require(result==str(code),'Unexpected HTTP '+result+' on '+path)


def health():
    require(run('curl','-fsS','--max-time','6',PORT+'/coreanalytics-version.txt')=='1.4.0','Wrong release')
    status('/voice-api/api/auth/session',401)
    status('/voice-api/api/studio/native-connections',401)
    status('/briefing-data/idx.json',200)
    status('/briefing-data/lasik.json',200)


def container(name):
    cid=native('ps','-q',name)
    require(re.fullmatch('[a-f0-9]{12,64}',cid),'Missing '+name)
    return cid


def pin():
    ids={}
    for name in ('voice-dashboard','nd-gateway','studio-worker','parquet-reader'):
        ref=SERVICE.image(name)
        expected=LOCK[REPOS[name]][1]
        ident=docker('image','inspect','--format','{{.Id}}',ref)
        handle=container('voice-auth' if name=='nd-gateway' else name)
        require(docker('inspect','--format','{{.Config.Image}} {{.Image}}',handle)==ref+' '+ident,'Native release changed')
        if ident!=expected and ident!=VERIFIED.get(REPOS[name]):
            with subprocess.Popen(['docker','image','save',ref],stdout=subprocess.PIPE) as child:
                subprocess.run(['python3',HERE/'verify-image-131.py',expected],stdin=child.stdout,check=True)
                require(child.wait()==0,'Incomplete image')
        ids[name]=ident
    return ids


def inspect_pt(fresh=False):
    SERVICE.verify()
    SERVICE.compose('exec','-T','--user','185:185','nd-gateway','python','-B','-',data=(HERE/'probe.py').read_bytes())
    summary=SERVICE.sql("""SELECT (SELECT count(*) FROM nd.person),
        (SELECT count(*) FROM ca_studio.connection_metadata),(SELECT count(*) FROM ca_studio.object_catalog),
        (SELECT count(*) FROM nd.activity WHERE action='open'),(SELECT count(*) FROM ca_identity.user_account WHERE is_active)""")
    print('Members | Connections | Objects | Lobby entries | Active identities', summary)
    if fresh:
        require(summary=='0|0|0|0|1','Expected a new empty tenant with one internal projection')
    for service in ('postgres-db','nd-gateway','studio-worker','studio-scheduler','parquet-reader'):
        cid=SERVICE.compose('ps','-q',service)
        require(docker('inspect','--format','{{.RestartCount}}',cid)=='0','Restart detected '+service)
        nets=json.loads(docker('inspect','--format','{{json .NetworkSettings.Networks}}',cid))
        expected={'ca-nd_private'}|({'ca-nd_entry'} if service=='nd-gateway' else set())
        require(set(nets)==expected,'Unexpected network '+service)
        mounts=json.loads(docker('inspect','--format','{{json .Mounts}}',cid))
        for m in mounts:
            if m['Type']=='volume':
                require(m['Name'] in ('ca-nd_pg','ca-nd_parquet','ca-nd_audit'),'Unexpected tenant volume')
            elif m['Type']=='bind':
                require(m['Source'].startswith(str(BASE)+'/') and not m['RW'],'Unexpected bind')
    print('PASS dedicated PG, directory, storage and network boundaries')


def boot():
    require(not MARKER.exists(), 'Already active')
    before=baseline()
    health()
    memory=int(re.search(r'MemAvailable:\s+(\d+)',Path('/proc/meminfo').read_text())[1])
    require(memory>2200*1024 and shutil.disk_usage(BASE).free>10*1024**3,'Insufficient capacity')
    require(docker('image','inspect',PG,'--format','{{.Os}}/{{.Architecture}}')=='linux/amd64','PostgreSQL image missing')
    pinned=pin()
    person=str(uuid.UUID(docker('exec','-i',container('voice-auth'),'python','-B','-',data=ADMIN)))
    require(not SERVICE.manifest.exists() or (BASE/'state/private.json').is_file(),'Unbound project')
    SERVICE.provision(person)
    time.sleep(4)
    inspect_pt(True)
    require(before==baseline(),'Native services changed')
    atomic(BASE/'prepared', json.dumps(dict(release=str(HERE),baseline=before,images=pinned)))
    health()
    print('PASS PT ready, native installation unchanged')


def put(web,src,path):
    docker('cp',src,web+':'+path+'.nd-next')
    docker('exec',web,'sh','-ec','chmod 644 "$1.nd-next"; mv -f "$1.nd-next" "$1"','sh',path)


def restore(web):
    require((BACKUP/'compose-native.sh').is_file(),'No backup')
    require(HELPER.read_text() in [(BACKUP/'compose-native.sh').read_text(),(BACKUP/'patched').read_text()],
            'Newer deployment detected, inspect before rollback')
    put(web,BACKUP/'index.html',HTML+'/index.html')
    put(web,BACKUP/'default.conf',CONF)
    docker('exec',web,'nginx','-t')
    docker('exec',web,'nginx','-s','reload')
    atomic(HELPER,(BACKUP/'compose-native.sh').read_text())
    if 'ca-nd_entry' in json.loads(docker('inspect','--format','{{json .NetworkSettings.Networks}}',web)):
        docker('network','disconnect',SERVICE.entry,web)
    if MARKER.exists():
        MARKER.rename(BASE/'inactive')
    health()
    print('Original UI restored. Tenant data retained.')


def check_active():
    health()
    status('/voice-api/api/nd/registry',401)
    status('/voice-api/api/nd/native/other/other/studio/native-connections',403)
    require(run('curl','-fsS','--max-time','8',PORT+'/')==(HERE/'web/index.html').read_text().strip(),'Wrong UI')
    for path in re.findall(r'[.]/(assets/[\w.-]+)',(HERE/'web/index.html').read_text()):
        status('/'+path,200)
    code=b"""import http.client
c=http.client.HTTPConnection('native-web',80,timeout=5)
c.request('GET','/voice-api/api/auth/session')
if c.getresponse().status!=401: raise SystemExit('Unexpected session verification')
"""
    SERVICE.compose('exec','-T','nd-gateway','python','-B','-',data=code)
    print('PASS native and PT HTTP routes, auth boundary, public feeds and UI')


def publish():
    prepared=json.loads((BASE/'prepared').read_text())
    before=baseline()
    require(prepared['release']==str(HERE) and before==prepared['baseline'],'Recheck the release')
    require(not MARKER.exists() and not BACKUP.exists(),'Prior publication detected')
    health()
    inspect_pt(True)
    web=container('voice-dashboard')
    cfg=HELPER.read_text()
    require(cfg.count(ANCHOR)==1 and str(OVERLAY) not in cfg,'Unexpected Compose configuration')
    patched=cfg.replace(ANCHOR,ANCHOR+' -f '+str(OVERLAY))
    nginx=docker('exec',web,'cat',CONF)
    anchor='    location /voice-api/ {'
    require(nginx.count(anchor)==1 and 'nd-gateway' not in nginx,'Unexpected Nginx configuration')
    live=BASE/'live'
    live.mkdir(exist_ok=True)
    live.chmod(0o755)
    newconf=live/'default.conf'
    newconf.write_text(nginx.replace(anchor,(HERE/'location.conf').read_text()+'\n'+anchor)+'\n')
    newconf.chmod(0o644)
    docker('cp',web+':'+HTML+'/assets/.',str(live/'assets'))
    for f in (HERE/'web/assets').iterdir():
        require(f.is_file() and not f.is_symlink(),'Unexpected asset')
        dst=live/'assets'/f.name
        require(not dst.exists() or sha256(dst.read_bytes()).digest()==sha256(f.read_bytes()).digest(),
                'Conflicting asset '+f.name)
        shutil.copyfile(f,dst)
        dst.chmod(0o644)
    (live/'assets').chmod(0o755)
    shutil.copy(HERE/'web/index.html',live/'index.html')
    volumes=[str(newconf)+':'+CONF+':ro',str(live/'assets')+':'+HTML+'/assets:ro',
             str(live/'index.html')+':'+HTML+'/index.html:ro']
    overlay=dict(services={'voice-dashboard':dict(volumes=volumes,networks={'default':{},'nd_entry':dict(aliases=['native-web'])})},
                 networks={'nd_entry':dict(external=True,name=SERVICE.entry)})
    atomic(OVERLAY,json.dumps(overlay))
    a=json.loads(native('config','--format','json'))
    b=json.loads(native('-f',OVERLAY,'config','--format','json'))
    for config in (a,b):
        config['services'].pop('voice-dashboard')
    require(a['services']==b['services'],'Unexpected changes to native services')
    BACKUP.mkdir()
    shutil.copy(HELPER,BACKUP/'compose-native.sh')
    (BACKUP/'patched').write_text(patched)
    docker('cp',web+':'+HTML+'/index.html',str(BACKUP/'index.html'))
    docker('cp',web+':'+CONF,str(BACKUP/'default.conf'))
    try:
        docker('network','connect','--alias','native-web',SERVICE.entry,web)
        docker('cp',str(HERE/'web/assets')+'/.',web+':'+HTML+'/assets/')
        put(web,newconf,CONF)
        docker('exec',web,'nginx','-t')
        docker('exec',web,'nginx','-s','reload')
        time.sleep(2)
        status('/voice-api/api/nd/registry',401)
        require(HELPER.read_text()==cfg and before==baseline(),'Concurrent native change')
        atomic(HELPER,patched)
        native('config','--quiet')
        put(web,live/'index.html',HTML+'/index.html')
        check_active()
        require(before==baseline(),'Native services changed')
        atomic(MARKER,str(HERE))
        print('PASS activation without restarting any native container')
    except BaseException:
        restore(web)
        raise


if __name__=='__main__':
    os.chdir(ROOT)
    require(os.geteuid()==0 and HERE.parent==BASE and (ROOT/'.env.native-mode').read_text().strip()=='STUDIO_COMPOSE_TARGET=2',
            'Invalid deployment target')
    # Image manifest IDs verified against images.lock by the streaming config verifier.
    VERIFIED={'studio-api':'sha256:c0166726e69bc70f069e206b17d12988b1d4c72f2f9c20dbcb4f190ca28a0b6b',
              'parquet-reader':'sha256:12927824fa57f53c40d24a0a70267e64e57d3cfdc30b3cefd9082f93b1347ffb',
              'studio-worker':'sha256:7c162ecdcdf6c314fd836e39798f909a2d6329fdf9e6496661c276011dfd0d64',
              'voice-dashboard':'sha256:9511ad67c0f6aad663b51061911cee0dbbed80cc1f2c47029d50ab80244a765c'}
    with open('/run/lock/coreanalytics-131.lock','w') as lock:
        fcntl.flock(lock,fcntl.LOCK_EX|fcntl.LOCK_NB)
        mode=sys.argv[1]
        if mode=='--prepare':
            boot()
        elif mode=='--publish':
            publish()
        elif mode=='--status':
            inspect_pt()
            if MARKER.exists():
                check_active()
        elif mode=='--rollback':
            require(MARKER.read_text()==str(HERE),'Another release is active')
            restore(container('voice-dashboard'))
        else:
            raise SystemExit('Unknown action')

