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


def locked(filename='images-140.lock'):
    refs = {}
    for line in (HERE/filename).read_text().splitlines():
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


# Menu Access updated voice-auth without recreating the invitation worker.
ea_previous = (old['repo_path']('studio-api')+'v1.3.4-windows-37f0adcd9d3e',
               'sha256:37f0adcd9d3e1600f88df326adc84f24d33b9b54b35de2820022b510a34a4f61')


def verify_current(refs, *, upgrading=False):
    verified = {}
    before = {}
    for service,repo in services.items():
        actual,ident=active(service)
        pair=refs[repo]
        if upgrading and service=='ea-invitation-worker' and actual==ea_previous[0]:
            pair=ea_previous
        require(actual==pair[0], 'Unexpected image for '+service)
        if pair not in verified:
            verified[pair]=old['verify'](*pair)
        require(verified[pair]==ident, 'Image changed for '+service)
        before[service]=ident
    return before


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
    require(not (folder/'sql-release').exists(), 'Use --sql-rollback for a SQL release')
    require(not (folder/'organization-release').exists(), 'Use --org-rollback for an organization release')
    before=json.loads((folder/'before.json').read_text())
    flags=[]
    if before['ea-invitation-worker'] != before['voice-auth']:
        require(old['verify'](*ea_previous)==before['ea-invitation-worker'], 'Check previous invitation worker')
        override=folder/'previous-ea.json'
        override.write_text(json.dumps({'services':{'ea-invitation-worker':{'image':ea_previous[0]}}}))
        flags=['-f',str(override)]
    if str(overlay) in helper.read_text():
        compose('stop','-t','60',*added)
        compose('rm','-f',*added)
    for path in (profile,helper):
        replace(path,(folder/path.name).read_text())
    if overlay.exists():
        overlay.rename(folder/'inactive-140.yml')
    since=time.time()
    compose(*flags,*up,*services)
    old['healthy'](port, before, since-180)
    print('Aplikasi kembali ke 1.3.4. Migrasi yang sudah commit tetap tersimpan.')


def patch_release(mode, env, port, text, helper_text, refs, backup):
    require(str(overlay) in helper_text and overlay.is_file(), 'Expected native 1.4.0')
    previous=locked('previous-140.lock')
    before={s:active(s) for s in all_services}
    rollback=mode.endswith('-rollback')
    sql=mode.startswith('--sql-')
    marker='sql-release' if sql else 'organization-release'
    if rollback:
        folder=Path(backup)
        validate_backup(folder)
        require((folder/marker).is_file(), 'Wrong backup type')
    # SQL and registry upgrades can be applied independently, in either order.
    # Reconstruct both ends from trusted manifests, never from live image tags.
    if sql:
        registry=locked('registry-140.lock')
        original=(folder/profile.name).read_text() if rollback else text
        if old['config'](original,registry)==original:
            previous=registry
        refs={**refs,'voice-dashboard':previous['voice-dashboard']}
        scope={'studio-api','studio-worker'}
    else:
        scope={'studio-api','voice-dashboard'}
        if (HERE/'sql-140.lock').is_file():
            patched=locked('sql-140.lock')
            if before['studio-worker'][0]==patched['studio-worker'][0]:
                refs=patched
                previous={**patched,'voice-dashboard':previous['voice-dashboard']}
                scope={'voice-dashboard'}
    changed={key for key in refs if refs[key]!=previous[key]}
    require(changed==scope, 'Unexpected patch scope')
    source,target=(refs,previous) if rollback else (previous,refs)
    affected={s:k for s,k in all_services.items() if k in changed}
    require(all(before[s][0]==source[k][0] for s,k in all_services.items()),'Check active 1.4.0 images')
    require(old['config'](text,source)==text, 'Unexpected image profile')
    expected={k:old['verify'](*target[k]) for k in changed}
    if rollback:
        require((folder/profile.name).read_text()==old['config'](text,target)
                and (folder/helper.name).read_text()==helper_text, 'Wrong patch backup')
    else:
        candidate=HERE/'candidate.json'
        candidate.write_text(json.dumps({'services':{s:{'image':target[k][0]} for s,k in affected.items()}}))
        flags=['-f',str(candidate)]
        future=json.loads(compose(*flags,'config','--format','json'))['services']
        current=json.loads(compose('config','--format','json'))['services']
        require(future=={s:({**v,'image':target[affected[s]][0]} if s in affected else v)
                         for s,v in current.items()} and set(affected)<=set(current), 'Unexpected Compose change')
        probe=(HERE/'probe-134-windows.py').read_text()
        if sql:
            # The base images also supply environment defaults absent from Compose config.
            probe += """
if service in ('studio-worker', 'voice-auth'):
    from app.services.studio_native_query_policy import native_production, production_queries
    if not native_production(service) or (service=='voice-auth' and not production_queries()):
        raise SystemExit('Check native SQL profile')
    if service=='studio-worker':
        from uuid import UUID
        from app.services.studio_dispatcher import driver_environment
        env=driver_environment(os.environ)
        if (env.get('C1_NATIVE_SQLSERVER_QUERY_TRIAL')!='YES_LOCAL_ONLY'
                or not env.get('STUDIO_DATASET_QUERY_EXECUTION_LOGIN')
                or not UUID(env.get('STUDIO_DATASET_QUERY_CONNECTION_ID',''))):
            raise SystemExit('Check SQL driver configuration')
"""
        for service in (('voice-auth','data-alert-worker','studio-worker','studio-scheduler') if sql
                        else ('voice-auth','data-alert-worker')):
            result=compose(*flags,'run','--rm','--no-deps','-T','--pull','never','--entrypoint','python',
                           service,'-B','-',data=probe)
            require('PASS '+service+' TLS, pool ' in result,'Probe failed for '+service)
            print(result.splitlines()[-1])
        if mode=='--org-probe':
            print('Paket organisasi terverifikasi. Migrasi belum dijalankan.')
            return
        if mode=='--sql-probe':
            print('Probe SQL Server lulus. Layanan tetap berjalan.')
            return
        if not sql:
            require(sys.stdin.isatty(),'Gunakan Terminal Mac interaktif')
            password=getpass.getpass('Password PostgreSQL jecisuser: ')
            require(password and '\n' not in password and '\r' not in password,'Invalid password')
            old['migrate'](env,'jecisuser',password,commit=False)
            if mode=='--org-preflight':
                print('Preflight organisasi lulus. ROLLBACK selesai. Organisasi belum diaktifkan.')
                return
        folder=Path(tempfile.mkdtemp(prefix='/root/coreanalytics-rollback-140.'))
        print('Cadangan konfigurasi',folder,flush=True)
        for path in (profile,helper):
            shutil.copy2(path,folder/path.name)
        (folder/'before.json').write_text(json.dumps({s:before[s][1] for s in affected}))
        (folder/marker).touch()
        if not sql:
            old['migrate'](env,'jecisuser',password,commit=True)
    require(profile.read_text()==text and helper.read_text()==helper_text
            and all(active(s)==before[s] for s in affected),'Deployment changed')
    if sql:
        # SIGTERM stops the dispatcher after its current job. Avoid switching
        # during an active Spark driver, allow time for pending work to drain.
        # Docker uses the PID column to filter ps results to this container.
        tasks=run('docker','top',compose('ps','-q','studio-worker'),'-eo','pid,comm').splitlines()[1:]
        require(tasks and not any('java' in t.lower() or 'spark' in t.lower() for t in tasks)
                and sum('python' in t for t in tasks)<=1, 'Worker busy. Retry in a quiet period.')
    def switch(settings,images):
        replace(profile,settings)
        compose('config','--quiet')
        if sql:
            # Give only the Spark dispatcher time to finish an in-flight job.
            # Python PID 1 in other services can ignore SIGTERM. Keep their
            # normal Compose stop limits and leave them up while Spark drains.
            compose(*up,'--timeout','3600','studio-worker')
            compose(*up,*(s for s in affected if s!='studio-worker'))
        else:
            compose(*up,*affected)
        old['healthy'](port,images,time.time(),version='1.4.0')
        check_web(port)
    try:
        switch(old['config'](text,target),{s:expected[k] for s,k in affected.items()})
        if not rollback and not sql:
            require(run('curl','-sS','--max-time','6','-o','/dev/null','-w','%{http_code}',
                        f'http://127.0.0.1:{port}/voice-api/api/studio/saas-admin')=='401','Check registry authentication')
            result=compose('exec','-T','voice-auth','python','-B','-',data="""
from app.services.identity_pg_connection import identity_connect
with identity_connect() as db:
    result=db.execute("SELECT ca_saas.native_admin_organizations(user_id) FROM ca_identity.user_account WHERE lower(username)='ronald' AND is_active AND NOT is_locked").fetchone()[0]
    if [item['slug'] for item in result]!=['nitrasanata-dharma']:
        raise SystemExit('Registry check failed')
    print('OK')
""")
            require(result=='OK','Unexpected organization access')
    except BaseException:
        print('Validasi gagal. Memulihkan aplikasi.',file=sys.stderr)
        switch(text,{s:before[s][1] for s in affected})
        raise
    if sql:
        print('Konfigurasi SQL dipulihkan.' if rollback else 'Pembaruan SQL Server aktif. API dan worker terverifikasi.')
        return
    print('Aplikasi dipulihkan. Skema tetap tersimpan.' if rollback else
          'PT Nitrasanata Dharma Tbk terdaftar. Admin internal ronald. Menunggu Owner dan aktivasi.')


def main(mode,backup=None):
    org=mode in ('--org-probe','--org-preflight','--org-deploy','--org-rollback')
    sql=mode in ('--sql-probe','--sql-deploy','--sql-rollback')
    require(org or sql or mode in ('--status','--probe','--preflight','--deploy','--rollback'), 'Invalid mode')
    require(Path('.env.native-mode').read_text().strip()=='STUDIO_COMPOSE_TARGET=2', 'Not production')
    refs=locked()
    text=profile.read_text()
    env=dict(line.split('=',1) for line in text.splitlines() if '=' in line and not line.startswith('#'))
    require(env.get('STUDIO_PARQUET_STORAGE')=='oss','Expected OSS')
    port=int(env.get('CORE_DASHBOARD_PORT') or '18080')
    require(0<port<65536,'Invalid dashboard port')
    helper_text=helper.read_text()
    if org or sql:
        return patch_release(mode,env,port,text,helper_text,refs,backup)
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
    before=verify_current(baseline(),upgrading=True)
    expected={k:old['verify'](*v) for k,v in refs.items()}
    preflight(refs)
    if mode=='--probe':
        print('Uji container 1.4.0 lulus. Migrasi belum diuji. Lanjutkan dengan --preflight.')
        return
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
    (folder/'before.json').write_text(json.dumps(before))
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
