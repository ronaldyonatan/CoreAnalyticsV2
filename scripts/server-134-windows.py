"""Production half of deploy-production-134-windows.sh. Invoked over an interactive SSH tty."""
import fcntl
import getpass
import json
import os
from pathlib import Path
import re
import shutil
import signal
import subprocess
import sys
import tempfile
import time

STAGE = Path(__file__).resolve().parent
PROFILE = Path('studio-compose-prod.env')
HELPER = Path('scripts/compose-native.sh')
OVERLAY = Path('docker-compose.windows.prod.json')
BASE = 'container-registry-1-registry.ap-southeast-5.cr.aliyuncs.com/poc-acs/coreanalytics/'
KEYS = {'studio-api':'CORE_VOICE_AUTH_RUNTIME_IMAGE', 'studio-worker':'CORE_STUDIO_WORKER_IMAGE',
        'parquet-reader':'CORE_PARQUET_READER_IMAGE', 'voice-dashboard':'CORE_VOICE_DASHBOARD_IMAGE'}
SERVICES = {'parquet-reader':'parquet-reader', 'historical-validation-worker':'parquet-reader',
            'studio-worker':'studio-worker', 'ea-invitation-worker':'studio-api',
            'voice-auth':'studio-api', 'voice-dashboard':'voice-dashboard', 'studio-scheduler':'studio-worker'}
PREVIOUS = {
    'voice-auth': ['v1.3.4-forensic-b965ed2d2308', 'v1.3.4-windows-37f0adcd9d3e','v1.3.4-windows-67684ba98572'],
    'voice-dashboard': ['v1.3.4-forensic-progress-8941f68ebb90', 'v1.3.4-forensic-de2205a7060f',
                        'v1.3.4-windows-4d080c6fb57c','v1.3.4-windows-d7c431ef5694'],
    'parquet-reader': ['v1.3.4-refresh-c27cd0d096a7'],
    'historical-validation-worker': ['v1.3.4-refresh-c27cd0d096a7'],
    'studio-worker': ['v1.3.4-sqlquery-bb13bb776720'],
    'studio-scheduler': ['v1.3.0-workerfix', 'v1.3.4-sqlquery-bb13bb776720'],
    'ea-invitation-worker': ['v1.3.1-d3baf07ee495', 'v1.3.4-refresh-11b2822d7e7a',
                             'v1.3.4-sqlquery-5129eb16a932','v1.3.4-forensic-b965ed2d2308',
                             'v1.3.4-windows-37f0adcd9d3e','v1.3.4-windows-67684ba98572'],
}
UP = ('up','-d','--no-deps','--pull','never','--no-build','--force-recreate')
GROUP_SERVICES = ('voice-auth','voice-dashboard')
ANCHORED = '-f docker-compose.forensics.prod.yml'
EXTRA = '-f ' + str(OVERLAY)


def require(condition, message):
    if not condition:
        raise SystemExit(message)


def run(*cmd, data=None):
    return subprocess.run(cmd, check=True, text=True, input=data, stdout=subprocess.PIPE).stdout.strip()


def compose(*args, data=None):
    return run('bash', str(HELPER), *args, data=data)


def repo_path(repo):
    return BASE + ('studio-worker' if repo == 'studio-api' else repo) + ':'


def locked():
    refs = {}
    for line in (STAGE/'images.lock').read_text().splitlines():
        repo, tag, digest = line.split()
        require(repo in KEYS and repo not in refs and re.fullmatch('sha256:[a-f0-9]{64}',digest)
                and tag == 'v1.3.4-windows-'+digest[7:19], 'Lock image tidak valid')
        refs[repo] = (repo_path(repo)+tag, digest)
    require(refs.keys() == KEYS.keys(), 'Lock image tidak lengkap')
    return refs


def verify(ref, expected):
    image, platform = run('docker','image','inspect','--format','{{.Id}} {{.Os}}/{{.Architecture}}',ref).split()
    require(platform == 'linux/amd64', 'Arsitektur image salah')
    if image != expected:
        with subprocess.Popen(['docker','image','save',ref],stdout=subprocess.PIPE) as proc:
            subprocess.run(['python3',str(STAGE/'verify-image-131.py'),expected], stdin=proc.stdout, check=True)
            require(proc.wait()==0, 'Arsip Docker tidak lengkap')
    return image


def config(text, refs):
    lines = text.splitlines()
    for repo in refs:
        key = KEYS[repo]
        matches = [i for i,line in enumerate(lines) if line.startswith(key+'=')]
        require(len(matches)==1, 'Periksa konfigurasi '+key)
        lines[matches[0]] = key+'='+refs[repo][0]
    return '\n'.join(lines)+'\n'


def overlay(refs=None):
    result = {}
    for service, repo in SERVICES.items():
        item = {}
        if refs:
            item['image'] = refs[repo][0]
        if service not in ('voice-dashboard','parquet-reader'):
            env = {'CORE_PG_POOL_PROFILE':'production','CORE_PG_POOL_SERVICE':service}
            if service in ('voice-auth','studio-worker'):
                env.update(STUDIO_DATASET_REFRESH='oss', STUDIO_FORENSIC_WINDOWS='oss')
            if service in ('voice-auth','studio-worker','historical-validation-worker'):
                env['STUDIO_OSS_CANDIDATES']='1'
            item['environment'] = env
        if service == 'ea-invitation-worker':
            item['extra_hosts'] = ['${CORE_STUDIO_DOCKER_PG_HOST}=${CORE_STUDIO_DOCKER_PG_HOSTADDR}']
        if item:
            result[service] = item
    return json.dumps({'services':result}, indent=2)+'\n'


def current(refs):
    active = {}
    for service, repo in SERVICES.items():
        ids = compose('ps','-q',service).split()
        require(len(ids)==1, 'Butuh satu container aktif untuk '+service)
        ref, ident, status = run('docker','inspect','--format','{{.Config.Image}} {{.Image}} {{.State.Status}}',ids[0]).split()
        require(status=='running' and ref in [repo_path(repo)+v for v in PREVIOUS[service]]+[refs[repo][0]],
                'Periksa baseline '+service+' ('+ref+')')
        require(run('docker','image','inspect','--format','{{.Id}}',ref)==ident,
                'Tag image pemulihan berbeda untuk '+service)
        active[service] = {'image':ref}
    return active


def probes(refs, groups_only=False):
    path = STAGE/'candidate.json'
    path.write_text(overlay(refs))
    compose('-f',str(path),'config','--quiet')
    cmd = ['-f',str(path),'run','--rm','--no-deps','-T','--pull','never']
    for service in SERVICES:
        if groups_only and service != 'voice-auth':
            continue
        if service in ('voice-dashboard','parquet-reader'):
            continue
        # Use the normal uid/gid drop for Spark services.
        args = [service,'python','-'] if service.startswith('studio-') else ['--entrypoint','python',service,'-']
        print('Uji',service)
        message = compose(*cmd,*args,data=(STAGE/'probe-134-windows.py').read_text())
        require('PASS '+service+' TLS, pool ' in message, 'Probe pool tidak selesai')
        print(message.splitlines()[-1])
    if groups_only:
        return
    result = compose(*cmd,'--entrypoint','python','historical-validation-worker','-','--release-134',
                     data=(STAGE/'probe-oss-131.py').read_text())
    if result.endswith('CA131_OSS=delete-denied'):
        raise SystemExit('OSS menolak DeleteObject. Migrasi belum dimulai. Jalankan --oss-info di Mac dan tinjau izin bersama admin OSS.')
    require(result.endswith('CA131_OSS=ok'), 'Periksa izin baca, tulis dan hapus objek uji OSS')
    result = compose(*cmd,'studio-worker','python','-',data=(STAGE/'probe-window-oss-134.py').read_text())
    require(result.endswith('PASS_OSS_WINDOW'), 'Uji penggabungan OSS gagal')
    print('Uji OSS untuk audit, Parquet dan penggabungan data tiga hari selesai.')


def migrate(env, user, password, *, commit):
    script = (STAGE/'migration.sql').read_text()
    require(script.endswith('COMMIT;\n') and script.count('\nCOMMIT;') == 1, 'Transaksi migrasi tidak valid')
    action = 'COMMIT' if commit else 'ROLLBACK'
    sql = STAGE/'transaction.sql'
    sql.write_text(script[:-8]+action+';\n\\echo DONE_'+action+'\n')
    ca = Path(env['CORE_STUDIO_PG_CA_FILE'])
    require(ca.is_absolute() and ca.is_file(), 'CA PostgreSQL tidak ditemukan')
    result = run('docker','run','--rm','-i','--network','bridge',
        '--mount',f'type=bind,src={ca},dst=/tmp/postgres-ca.crt,readonly',
        '--mount',f'type=bind,src={sql},dst=/tmp/migration.sql,readonly',
        '-e','PGHOST='+env['CORE_STUDIO_DOCKER_PG_HOST'], '-e','PGHOSTADDR='+env['CORE_STUDIO_DOCKER_PG_HOSTADDR'],
        '-e','PGPORT='+(env.get('CORE_STUDIO_DOCKER_PG_PORT') or '5432'),
        '-e','PGSSLMODE=verify-full','-e','PGSSLROOTCERT=/tmp/postgres-ca.crt','-e','PGCONNECT_TIMEOUT=10',
        'postgres:16-alpine','sh','-c',
        'IFS= read -r PGPASSWORD || exit 1; export PGPASSWORD; exec psql -X -w -v ON_ERROR_STOP=1 -U "$1" -d coreanalytics -f /tmp/migration.sql',
        'sh', user, data=password+'\n')
    require(result.endswith('DONE_'+action) and action in result.splitlines(), 'Konfirmasi transaksi tidak diterima')
    print('Migrasi PostgreSQL',action)


def healthy(port, expected, since, version='1.3.4'):
    uid = '00000000-0000-4000-8000-000000000000'
    api = f'http://127.0.0.1:{port}/voice-api/api/'
    routes = {'enterprise-architecture/access':'401','user-appearance/'+uid:'401',
              'studio/native-connections/stored-datasets/'+uid+'/refresh-settings':'403',
              'studio/historical-validation/'+uid+'/windows':'403'}
    ids = {s:compose('ps','-q',s) for s in expected}
    for _ in range(45):
        try:
            for service, cid in ids.items():
                row = run('docker','inspect','--format',
                          '{{.Image}} {{.State.Status}} {{.RestartCount}} {{if .State.Health}}{{.State.Health.Status}}{{end}}',cid)
                fields = row.split()
                require(fields[:3]==[expected[service],'running','0'], 'Container tidak stabil untuk '+service)
            if 'historical-validation-worker' in ids:
                worker = ids['historical-validation-worker']
                if run('docker','inspect','--format','{{.State.Health.Status}}',worker) != 'healthy':
                    time.sleep(2)
                    continue
                run('docker','exec',worker,'python3','-c',
                    'import os,sys;sys.exit(os.stat("/var/lib/coreanalytics/validation/.worker-heartbeat").st_mtime < '+str(since)+')')
            # An anonymous empty request must reach session validation, never create a group.
            if run('curl','-sS','--max-time','4','-o','/dev/null','-w','%{http_code}',
                   '-H','Content-Type: application/json','--data','{}',api+'management/groups') != '401':
                time.sleep(2)
                continue
            if (run('curl','-fsS','--max-time','4',f'http://127.0.0.1:{port}/coreanalytics-version.txt')==version
                and all(run('curl','-sS','--max-time','4','-o','/dev/null','-w','%{http_code}',api+url)==code
                        for url,code in routes.items())):
                return
        except subprocess.CalledProcessError:
            pass
        time.sleep(2)
    raise SystemExit('Pemeriksaan layanan HTTP atau heartbeat gagal')


def replace(path, text):
    with tempfile.NamedTemporaryFile(mode='w',dir=path.parent,delete=False) as temp:
        temp.write(text)
        if path.exists():
            os.fchmod(temp.fileno(),path.stat().st_mode & 0o777)
    os.replace(temp.name,path)


def switch(refs, expected, active, settings, helper, port, commit):
    backup = Path(tempfile.mkdtemp(prefix='/root/coreanalytics-rollback-134windows.'))
    print('Cadangan konfigurasi', backup)
    for path in (PROFILE, HELPER, OVERLAY):
        if path.exists():
            shutil.copy2(path,backup/path.name)
    old = backup/'active.json'
    old.write_text(json.dumps({'services':active},indent=2))
    changed = False
    try:
        # Close both sources of new work. The transaction checks leases again under lock.
        compose('stop','-t','60','studio-scheduler','voice-auth')
        commit()
        changed = True
        replace(OVERLAY,overlay())
        replace(PROFILE,settings)
        replace(HELPER,helper)
        compose('config','--quiet')
        require(set(compose('config','--images').splitlines()) == {v[0] for v in refs.values()},
                'Image Compose tidak cocok setelah penggantian konfigurasi')
        since = time.time()
        primary = {k:v for k,v in expected.items() if k!='studio-scheduler'}
        compose(*UP,*primary)
        healthy(port,primary,since)
        compose(*UP,'studio-scheduler')
        time.sleep(8)
        healthy(port,expected,since)
    except BaseException:
        print('Rilis dihentikan. Memulihkan layanan. Migrasi yang sudah commit tetap tersimpan.',file=sys.stderr)
        if changed:
            for path in (HELPER,PROFILE,OVERLAY):
                saved = backup/path.name
                if saved.exists():
                    replace(path,saved.read_text())
                elif path == OVERLAY and path.exists():
                    path.unlink()
            compose('-f',str(old),*UP,*SERVICES)
        else:
            compose('start','voice-auth','studio-scheduler')
        raise
    print('Rilis 1.3.4 selesai. Tujuh container, API dan heartbeat Forensics terverifikasi.')


def switch_groups(expected, active, settings, port, commit):
    backup = Path(tempfile.mkdtemp(prefix='/root/coreanalytics-rollback-134groups.'))
    print('Cadangan konfigurasi', backup)
    shutil.copy2(PROFILE, backup/PROFILE.name)
    old = backup/'active.json'
    old.write_text(json.dumps({'services':{s:active[s] for s in GROUP_SERVICES}},indent=2))
    # The additive function is safe with the previous API. Keep services online until commit succeeds.
    commit()
    try:
        replace(PROFILE,settings)
        compose('config','--quiet')
        compose(*UP,*GROUP_SERVICES)
        healthy(port,expected,time.time())
    except BaseException:
        print('Memulihkan API dan dashboard. Migrasi 124–125 tetap tersimpan.',file=sys.stderr)
        replace(PROFILE,(backup/PROFILE.name).read_text())
        compose('-f',str(old),*UP,*GROUP_SERVICES)
        raise
    print('Update Menu Access 1.3.4 selesai. API, dashboard dan pemeriksaan sesi terverifikasi.')


def main(mode, user, scope='windows'):
    require(mode in ('--preflight','--deploy') and re.fullmatch('[A-Za-z_][A-Za-z0-9_]*',user),'Argumen salah')
    require(scope in ('windows','groups'), 'Lingkup rilis salah')
    groups_only = scope == 'groups'
    require(Path('.env.native-mode').read_text().strip()=='STUDIO_COMPOSE_TARGET=2','Target bukan production')
    helper = HELPER.read_text()
    if groups_only:
        require(EXTRA in helper, 'Update Menu Access membutuhkan rilis 1.3.4 windows')
    require(helper.count(ANCHORED)==1 and helper.count(EXTRA)<=1, 'Periksa overlay Forensics')
    if EXTRA not in helper:
        require(not OVERLAY.exists(), 'Ada overlay yang belum terdaftar')
        helper = helper.replace(ANCHORED, ANCHORED+' '+EXTRA)
    else:
        require(OVERLAY.read_text()==overlay(), 'Overlay sudah berubah')
    text = PROFILE.read_text()
    env = dict(line.split('=',1) for line in text.splitlines() if '=' in line and not line.startswith('#'))
    require(env.get('STUDIO_PARQUET_STORAGE')=='oss', 'Target Parquet bukan OSS')
    port = int(env.get('CORE_DASHBOARD_PORT') or '18080')
    compose('config','--quiet')
    refs = locked()
    active = current(refs)
    selected = refs
    if groups_only:
        selected = {SERVICES[s]:refs[SERVICES[s]] for s in GROUP_SERVICES}
        for service, repo in SERVICES.items():
            image = active[service]['image']
            require(image.startswith(repo_path(repo)+'v1.3.4-windows-') and
                    (repo in selected or image == refs[repo][0]), 'Baseline tidak cocok untuk '+service)
        for service in GROUP_SERVICES:
            require(env.get(KEYS[SERVICES[service]]) == active[service]['image'],
                    'Konfigurasi dan container aktif berbeda untuk '+service)
    settings = config(text,selected)
    for ref, digest in selected.values():
        verify(ref,digest)
    probes(refs, groups_only)
    require(sys.stdin.isatty(), 'Jalankan dari terminal interaktif')
    password = getpass.getpass('Password PostgreSQL '+user+': ')
    require(password and '\n' not in password and '\r' not in password, 'Password tidak valid')
    migrate(env,user,password,commit=False)
    if mode == '--preflight':
        print('Preflight lulus. Migrasi dibatalkan dan layanan tetap berjalan.')
        return
    images = {}
    for repo, (ref,digest) in selected.items():
        subprocess.run(['docker','push',ref],check=True)
        subprocess.run(['docker','pull','--platform','linux/amd64',ref],check=True)
        images[repo] = verify(ref,digest)
    require(PROFILE.read_text()==text and current(refs)==active, 'Konfigurasi berubah selama pemeriksaan')
    if groups_only:
        require(HELPER.read_text()==helper and OVERLAY.read_text()==overlay(), 'Overlay berubah selama pemeriksaan')
        expected = {s:images[SERVICES[s]] for s in GROUP_SERVICES}
        switch_groups(expected,active,settings,port,lambda: migrate(env,user,password,commit=True))
        return
    expected = {service:images[repo] for service,repo in SERVICES.items()}
    switch(refs,expected,active,settings,helper,port,lambda: migrate(env,user,password,commit=True))


if __name__ == '__main__':
    require(re.fullmatch(r'/tmp/cawindows134\.[a-zA-Z0-9]+',str(STAGE)), 'Direktori rilis tidak valid')
    os.umask(0o077)
    os.chdir('/root/project/coreanalytics')
    def interrupted(*_):
        raise SystemExit('Eksekusi terputus')
    for sig in (signal.SIGHUP,signal.SIGTERM):
        signal.signal(sig,interrupted)
    with open('/run/lock/coreanalytics-131.lock','w') as lock:
        fcntl.flock(lock,fcntl.LOCK_EX | fcntl.LOCK_NB)
        main(*sys.argv[1:])
