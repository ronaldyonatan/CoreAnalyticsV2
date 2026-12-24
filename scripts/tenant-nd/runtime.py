"""Dedicated PT instance. No ports or external volumes in the production project."""
import base64
import json
import os
from pathlib import Path
import secrets
import subprocess
import time
import uuid

HERE = Path(__file__).resolve().parent
PG = 'postgres@sha256:73e58c1416f6a41db12def341b6ae0b2da6f279e7a8474c866ea7f81c5634986'
REG = 'container-registry-1-registry.ap-southeast-5.cr.aliyuncs.com/poc-acs/coreanalytics/'
REPOS = {'nd-gateway':'studio-api', 'studio-worker':'studio-worker', 'studio-scheduler':'studio-worker',
         'parquet-reader':'parquet-reader', 'voice-dashboard':'voice-dashboard'}
LOCK = {k:(tag, digest) for k, tag, digest in (line.split() for line in (HERE/'images.lock').read_text().splitlines())}
os.umask(0o077)


def require(ok, message):
    if not ok:
        raise RuntimeError(message)


def run(*args, data=None, check=True):
    return subprocess.run(args, input=data, check=check, stdout=subprocess.PIPE, timeout=300).stdout.decode().strip()


class Instance:
    def __init__(self, path, trial=False):
        self.path = path.resolve()
        self.project = 'ca-nd-test' if trial else 'ca-nd'
        self.trial = trial
        self.cli = ['docker','--context','desktop-linux'] if trial else ['docker']
        self.manifest = self.path/'compose.json'
        self.entry = self.project+'_entry'
        self.pg = self.project+'-postgres-db-1'

    def docker(self, *args, **kwargs):
        return run(*self.cli, *args, **kwargs)

    def compose(self, *args, **kwargs):
        return self.docker('compose','-p',self.project,'-f',self.manifest,*args,**kwargs)

    def sql(self, sql):
        return self.docker('exec','-i',self.pg,'psql','-XqAtw','-v','ON_ERROR_STOP=1','-U','postgres',
                           '-d','coreanalytics', data=sql.encode())

    def image(self, name):
        key = REPOS[name]
        tag = LOCK[key][0]
        return ('coreanalytics-140-'+key if self.trial else REG+('studio-worker' if key=='studio-api' else key))+':'+tag

    def provision(self, admin, extra=None):
        admin = str(uuid.UUID(admin))
        require(self.trial or (self.path == Path('/root/coreanalytics-nd/state') and not extra),
                'Invalid production state')
        self.path.mkdir(mode=0o700, parents=True, exist_ok=True)
        keyfile = self.path/'private.json'
        if not keyfile.exists():
            require(not self.docker('volume','ls','-q','--filter','name=^'+self.project+'_'),
                    'Volume already exists without binding')
            require(not self.docker('ps','-aq','--filter','label=com.docker.compose.project='+self.project),
                    'Project name is in use')
            keys = {k:secrets.token_hex(32) for k in
                    ['coreanalytics_app','coreanalytics_pipeline_worker','studio_directory','postgres','vault','preview','reader','bridge']}
            keys.update(admin=admin, tenant=str(uuid.uuid4()), slot=str(uuid.uuid4()))
            with keyfile.open('x') as fp:
                json.dump(keys, fp)
        keys = json.loads(keyfile.read_text())
        require(keys['admin']==admin,'Native ID changed. Reassignment requires review.')
        for name in ['vault','preview','reader','bridge']:
            file = self.path/(name+'.key')
            if not file.exists():
                file.write_text(keys[name]+'\n')
            require(file.read_text().strip()==keys[name],'Key mismatch')
            # Only the owner of the 0700 directory and containers mounting individual files have access.
            file.chmod(0o400)
        ca = self.path/'pg-ca.crt'
        if not ca.exists():
            self.docker('run','--rm','--platform','linux/amd64','--network','none','--pull=never',
                '-v',str(self.path)+':/cert',PG,'sh','-ec',
                'openssl req -x509 -newkey rsa:3072 -nodes -keyout /cert/server.key -out /cert/pg-ca.crt '
                '-days 730 -subj /CN=postgres-db -addext subjectAltName=DNS:postgres-db 2>/dev/null; chmod 644 /cert/pg-ca.crt; chmod 600 /cert/server.key')
        services = json.loads((HERE/'services.json').read_text())
        for name, svc in services.items():
            svc.update(image=self.image(name), mem_limit={'studio-worker':'1024m','studio-scheduler':'256m','nd-gateway':'512m','parquet-reader':'384m'}[name],
                       cpus=1.0, pids_limit=256, logging=dict(driver='json-file', options={'max-size':'10m','max-file':'3'}))
            svc['volumes'] = [v.replace('/ND/', str(self.path)+'/').replace('/PACKAGE/', str(HERE)+'/') for v in svc['volumes']]
            if name != 'parquet-reader':
                # Bind macOS files only as inputs. The runtime requires 0400 owned by its own uid.
                svc['user']='0:0'
                svc.setdefault('tmpfs',[]).append('/run/nd-keys:size=64k,mode=0755')
                keys_used = ['vault'] if name!='nd-gateway' else ['vault','preview','reader','bridge']
                commands = ['install -m 0400 -o 185 -g 185 /input/'+k+'.key /run/nd-keys/'+k+'.key' for k in keys_used]
                svc['volumes'] = [v for v in svc['volumes'] if '.key:' not in v]+[
                    str(self.path/(k+'.key'))+':/input/'+k+'.key:ro' for k in keys_used]
                if name=='nd-gateway':
                    commands.append('mkdir -p /run/studio && ln -sf /run/nd-keys/bridge.key /run/studio/bridge.key')
                    commands.append('exec python -m app.services.studio_worker_entrypoint python /code/gateway.py')
                    svc['environment'].update(C1_STUDIO_PREVIEW_KEY_FILE='/run/nd-keys/preview.key',
                        STUDIO_PARQUET_READER_TOKEN_FILE='/run/nd-keys/reader.key')
                else:
                    commands.append('exec python -m app.services.studio_worker_entrypoint "$$@"')
                svc['entrypoint']=['sh','-ec','; '.join(commands),'entrypoint']
                svc['environment']['C1_STUDIO_CONNECTION_VAULT_KEY_FILE']='/run/nd-keys/vault.key'
            env = svc['environment']
            env.update(STUDIO_DATASET_QUERY_CONNECTION_ID='', CORE_SQL_QUERY_PRODUCTION='',
                       C1_STUDIO_NATIVE_SQL_QUERY_PREVIEW='', C1_STUDIO_NATIVE_SQL_QUERY_SAVE='',
                       STUDIO_DATASET_QUERY_SQLSERVER_ENABLED='false')
            if name=='nd-gateway':
                env.update(CORE_IDENTITY_PG_PASSWORD=keys['coreanalytics_app'], DIRECTORY_PASSWORD=keys['studio_directory'],
                           ND_ADMIN=admin, ND_TENANT=keys['tenant'], STUDIO_SLOT=keys['slot'],
                           STUDIO_FERNET_KEY=base64.urlsafe_b64encode(bytes.fromhex(keys['vault'])).decode())
                if self.trial:
                    env['ND_TRIAL']='1'
            elif name.startswith('studio-'):
                env['C1_PIPELINE_WORKER_PASSWORD']=keys['coreanalytics_pipeline_worker']
        services['postgres-db']=dict(image=PG, platform='linux/amd64', networks=['private'], restart='unless-stopped',
            mem_limit='384m',cpus=0.75, environment=dict(POSTGRES_PASSWORD=keys['postgres'],POSTGRES_DB='coreanalytics'),
            volumes=['pg:/var/lib/postgresql/data',str(ca)+':/pg-ca.crt:ro',str(self.path/'server.key')+':/tls.key:ro'],
            entrypoint=['sh','-ec','install -m 0600 -o postgres -g postgres /tls.key /tmp/tls.key; '
                'exec docker-entrypoint.sh postgres -c ssl=on -c ssl_cert_file=/pg-ca.crt -c ssl_key_file=/tmp/tls.key -c shared_buffers=64MB'])
        nets = {'private':{'internal':True},'entry':{'internal':True}}
        if extra and self.trial:
            services['native-web']=extra
            nets['test']={}
        config = dict(services=services,networks=nets,volumes={x:{} for x in ('pg','parquet','audit')})
        stage = self.path/'proposed.json'
        stage.write_text(json.dumps(config))
        stage.replace(self.manifest)
        self.compose('up','-d','--pull','never','postgres-db')
        for _ in range(70):
            if self.docker('exec',self.pg,'pg_isready','-h','127.0.0.1','-U','postgres','-d','coreanalytics',
                           check=False).endswith('accepting connections'):
                break
            time.sleep(1)
        else:
            raise RuntimeError('New database unavailable')
        if not self.sql("SELECT to_regclass('public.studio_binding')"):
            require(self.sql("SELECT count(*) FROM pg_namespace WHERE nspname IN ('ca_identity','ca_studio','nd')")=='0',
                    'Not a fresh database')
            ddl=(HERE/'structure.sql').read_text().replace('__PREVIEW__', keys['preview'])
            grants = ''.join(f"ALTER ROLE {r} LOGIN PASSWORD '{keys[r]}';\n" for r in
                             ['studio_directory','coreanalytics_app','coreanalytics_pipeline_worker'])
            self.sql('BEGIN;\n'+ddl+'\n'+grants+(HERE/'directory.sql').read_text()+f"""
                INSERT INTO public.studio_binding VALUES (1,'{keys["tenant"]}');
                INSERT INTO nd.installation(tenant,slot,source_admin)
                VALUES ('{keys["tenant"]}','{keys["slot"]}','{admin}'); COMMIT;""")
        require(self.sql(f"""SELECT count(*) FROM nd.installation JOIN public.studio_binding USING(tenant)
             WHERE tenant='{keys["tenant"]}' AND slot='{keys["slot"]}' AND source_admin='{admin}' AND active""")=='1',
             'Organization binding mismatch')
        if not self.sql("SELECT to_regclass('ca_ea.workspace')"):
            self.sql('BEGIN;\n'+(HERE/'architecture.sql').read_text()+'\nCOMMIT;')
        if not self.sql("SELECT to_regclass('nd.feature_policy')"):
            self.sql('BEGIN;\n'+(HERE/'workspace.sql').read_text()+'\nCOMMIT;')
        self.docker('run','--rm','--platform','linux/amd64','--network','none','--pull=never',
                    '-v',self.project+'_parquet:/pq','-v',self.project+'_audit:/audit',PG,'sh','-ec',
                    'chmod 700 /pq /audit; chown 185:185 /pq /audit')
        self.compose('up','-d','--pull','never')
        ready = """import http.client
try:
    client=http.client.HTTPConnection('127.0.0.1',5010,timeout=2)
    client.request('GET','/voice-api/api/nd/registry')
    print(client.getresponse().status)
except OSError:
    pass
"""
        for _ in range(45):
            if self.compose('exec','-T','nd-gateway','python','-c',ready,
                check=False)=='403':
                break
            time.sleep(1)
        else:
            raise RuntimeError('Gateway unavailable')
        self.verify()

    def verify(self):
        for n in ('private','entry'):
            require(self.docker('network','inspect',self.project+'_'+n,'--format','{{.Internal}}')=='true','Network not private')
        for name in ('postgres-db','nd-gateway','studio-worker','studio-scheduler','parquet-reader'):
            container = self.compose('ps','-q',name)
            require(container and self.docker('inspect','--format','{{.State.Running}} {{len .HostConfig.PortBindings}}',container)=='true 0',
                    'Service unavailable or exposed: '+name)
        print('PASS PT database, isolated networks, service status and unauthenticated request rejection')

