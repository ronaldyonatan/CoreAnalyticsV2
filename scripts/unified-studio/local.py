"""Provision shared or dedicated Studio on Docker Desktop using installed images only."""
import argparse
import ipaddress
import base64
import json
import os
import re
import secrets
import subprocess
import time
import uuid
from pathlib import Path

HERE=Path(__file__).resolve().parent
ROOT=HERE.parents[1]
STATE=ROOT/'.release-backups/unified-local'
BRIDGE=STATE/'bridge'
os.chdir(ROOT)
os.umask(0o077)

def docker(*args,data=None,check=True):
    r=subprocess.run(['docker','--context','desktop-linux',*args],input=data,stdout=subprocess.PIPE,check=check,timeout=180)
    return r.stdout.decode().strip()

def sql(statement):
    return docker('exec','-i','postgres-db','sh','-ec',
       'PGPASSWORD="$POSTGRES_PASSWORD" psql -XqAtw -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d coreanalytics',data=statement.encode())

def check_local():
    if (ROOT/'.env.native-mode').read_text().strip()!='STUDIO_COMPOSE_TARGET=1' or not docker(
        'context','inspect','desktop-linux','--format','{{.Endpoints.docker.Host}}').startswith('unix://'):
        raise SystemExit('Local Docker Desktop required')
    if sql('select current_database()')!='coreanalytics':
        raise SystemExit('Wrong local database')

def prepare():
    check_local()
    BRIDGE.mkdir(parents=True,exist_ok=True)
    if not docker('network','ls','-q','--filter','name=^ca-local-studio-bridge$'):
        docker('network','create','--internal','ca-local-studio-bridge')
    if docker('network','inspect','--format','{{.Internal}}','ca-local-studio-bridge')!='true':
        raise SystemExit('Private bridge required')
    sql((ROOT/'voice-auth-backend/migrations/140_local_studio_bridge.sql').read_text())
    sql((ROOT/'voice-auth-backend/migrations/141_local_saas_admin.sql').read_text())
    sql((ROOT/'voice-auth-backend/migrations/142_local_organization_quotas.sql').read_text())
    sql((ROOT/'voice-auth-backend/migrations/143_local_quota_delivery.sql').read_text())
    sql((ROOT/'voice-auth-backend/migrations/144_local_organization_recovery.sql').read_text())

def schema(keys):
    # Copy DDL only. No organizations, accounts, credentials, jobs or objects from the native catalog.
    ddl=docker('exec','postgres-db','sh','-ec',
        'PGPASSWORD="$POSTGRES_PASSWORD" pg_dump --schema-only --no-comments -U "$POSTGRES_USER" -d coreanalytics -n ca_identity -n ca_studio -n ca_studio_preview')
    menus=sql("""SELECT json_agg(json_build_object('menu_id',menu_id,'menu_code',menu_code,'menu_name',menu_name,
        'route_key',route_key,'sort_order',sort_order)) FROM ca_identity.menu WHERE is_active AND
        (menu_code='DATA_STUDIO' OR route_key IN ('dashboards','data_studio') OR route_key LIKE 'studio_%')""")
    roles=['coreanalytics_migrator','coreanalytics_app','coreanalytics_connections_writer','coreanalytics_pipeline_worker',
        'coreanalytics_e7a2_voice_reader','coreanalytics_e7a2_voice_migrator','coreanalytics_e7a2_voice_transfer_login','studio_directory']
    suffix=f"""
CREATE TABLE public.studio_binding(singleton integer primary key check(singleton=1),tenant uuid not null);
GRANT SELECT,INSERT ON public.studio_binding TO studio_directory;
GRANT USAGE ON SCHEMA ca_identity TO studio_directory;
GRANT UPDATE ON ca_identity.group_menu_access TO studio_directory;
GRANT SELECT ON ca_identity.menu TO studio_directory;
GRANT SELECT,INSERT,UPDATE ON ca_identity.user_account,ca_identity.user_group TO studio_directory;
GRANT SELECT,INSERT,DELETE ON ca_identity.user_session,ca_identity.user_group_member,ca_identity.group_menu_access TO studio_directory;
INSERT INTO ca_studio_preview.signing_secret(singleton,secret) VALUES (1,decode('{keys['preview']}','hex'));
INSERT INTO ca_identity.menu(menu_id,menu_code,menu_name,route_key,sort_order)
SELECT menu_id,menu_code,menu_name,route_key,sort_order FROM jsonb_to_recordset(
  convert_from(decode('{base64.b64encode(menus.encode()).decode()}','base64'),'UTF8')::jsonb)
AS x(menu_id uuid,menu_code text,menu_name text,route_key text,sort_order int);
"""
    return ddl, suffix, roles


def bootstrap(path,keys):
    ddl, suffix, roles = schema(keys)
    prefix='CREATE EXTENSION pgcrypto;\n'+''.join('CREATE ROLE '+r+' NOLOGIN;\n' for r in roles)
    for r in ['coreanalytics_app','coreanalytics_pipeline_worker','studio_directory']:
        prefix+=f"ALTER ROLE {r} LOGIN PASSWORD '{keys[r]}';\n"
    docker('exec','-i',path.name+'-postgres-db-1','psql','-v','ON_ERROR_STOP=1','-Xq','-U','postgres','-d','coreanalytics',
           data=('BEGIN;\n'+prefix+ddl+'\n'+suffix+'\nCOMMIT;').encode())

def service_templates(slot,path,keys,base):
    services={}
    configs=json.loads(docker('inspect',*['coreanalyticsv2-'+name+'-1' for name in base]))
    for name,c in zip(base,configs):
        config=c['Config']
        image=config['Image']
        service=dict(image=image,networks=['private'],restart='unless-stopped',security_opt=['no-new-privileges:true'],
                     tmpfs=['/tmp:size=512m,mode=1777'],platform='linux/amd64')
        # Spark extracts its Snappy JNI library into /tmp. Use the same
        # container-local writable layer as the native worker, not a noexec tmpfs.
        if name=='studio-worker':
            service.pop('tmpfs')
        services[name]=service
        if config['User']:service['user']=config['User']
        if config['Entrypoint']:service['entrypoint']=config['Entrypoint']
        if config['Cmd']:service['command']=config['Cmd']
        env={}
        for raw in config['Env']:
            k,v=raw.split('=',1)
            # Clone feature switches and paths only. Never import server credentials or source allowlists.
            if k.startswith(('C1_', 'STUDIO_', 'CORE_IDENTITY_PG_', 'CORE_STUDIO_', 'CORE_PG_POOL_')) and (
                v in ('YES_LOCAL_ONLY','postgres-db','5432','coreanalytics','coreanalytics_app','185','local','local[2]',
                    'native-worker','true','false','postgres','http://parquet-reader:8090',name)
                or v.startswith(('/run/','/var/lib/coreanalytics/','/opt/','/app/','/usr/'))):
                env[k]=v
        service['environment']=env
        env.update(PYTHONDONTWRITEBYTECODE='1',SPARK_LOCAL_IP='127.0.0.1')
        mounts=[]
        for mount in c['Mounts']:
            dst=mount['Destination']
            if dst in ('/var/lib/coreanalytics/parquet','/var/lib/coreanalytics/audit'):
                mounts.append(dst.split('/')[-1]+':'+dst+('' if mount['RW'] else ':ro'))
            elif dst.startswith('/opt/reader/') and dst.endswith('.py'):
                mounts.append(mount['Source']+':'+dst+':ro')
            elif dst.startswith('/run/'):
                filename='reader.key' if dst.endswith('/parquet_reader_secret') else Path(dst).name
                if filename in ['pg-ca.crt','reader.key','vault.key','preview.key']:
                    mounts.append(str(path/filename)+':'+dst+':ro')
        if name=='voice-auth':
            service.update(image='coreanalytics-voice-auth:presentation-local',entrypoint=['python','/app/unified_studio.py'],command=[],
               networks={'private':{},'bridge':{'aliases':['studio-'+slot.hex]}})
            env.update(CORE_API_URL='http://127.0.0.1:1',BEAM_X_CONNECTION='disabled',BEAM_X_TOKEN='disabled',CORE_IDENTITY_PG_PASSWORD=keys['coreanalytics_app'],DIRECTORY_PASSWORD=keys['studio_directory'],
                STUDIO_SLOT=str(slot),CORE_USER_AVATAR_LOCAL='YES_LOCAL_ONLY',CORE_IDENTITY_PASSWORD_PROVIDER='postgres',
                CORE_SESSION_COOKIE_SECURE='false',STUDIO_FERNET_KEY=base64.urlsafe_b64encode(bytes.fromhex(keys['vault'])).decode())
            mounts+=[str(HERE/'service.py')+':/app/unified_studio.py:ro',str(path/'bridge.key')+':/run/studio/bridge.key:ro']
        if name in ('studio-scheduler','studio-worker','dataset-health-worker','historical-validation-worker'):
            env['C1_PIPELINE_WORKER_PASSWORD']=keys['coreanalytics_pipeline_worker']
        if name in ('voice-auth','studio-worker','studio-scheduler'):
            query_config = path / 'sql-query.json'
            if query_config.exists():
                rule = json.loads(query_config.read_text())
                login = rule['execution_login']
                if not re.fullmatch(r'[A-Za-z_][A-Za-z0-9_.@\\-]{0,127}', login) or login.lower() in ('sa','dbo'):
                    raise SystemExit('Invalid read-only SQL Server login')
                env.update(STUDIO_DATASET_QUERY_CONNECTION_ID=str(uuid.UUID(rule['connection_id'])),
                           STUDIO_DATASET_QUERY_EXECUTION_LOGIN=login)
            sources=path/'sources.txt'
            hosts=[str(ipaddress.IPv4Address(ip.strip())) for ip in sources.read_text().splitlines() if ip.strip()] if sources.exists() else []
            env.update(STUDIO_SQL_HOST_POLICY='allowlist',STUDIO_ALLOWED_SQL_HOSTS=','.join(hosts),
                       STUDIO_SQL_ALLOW_PRIVATE='true' if hosts and name=='studio-worker' else 'false',C1_STUDIO_NATIVE_SQL_PRIVATE_IPS=','.join(hosts),
                       C1_PIPELINE_ALLOWED_IPS=','.join(hosts),
                       STUDIO_SQL_ALLOWED_NETWORKS=','.join(h+'/32' for h in hosts))
        service['volumes']=mounts
    return services


def build(slot):
    shared_tenant = sql(f"SELECT tenant FROM ca_saas.studio_instance WHERE slot='{slot}' AND deployment='shared'")
    if shared_tenant:
        import shared
        tenant=uuid.UUID(shared_tenant)

    path=STATE/('unified'+slot.hex)
    path.mkdir(exist_ok=True)
    private=path/'keys.json'
    if not private.exists():
        if docker('volume','ls','-q','--filter','name=^'+path.name+'_pg$'):
            raise SystemExit('Existing volume but no local keys')
        temporary=private.with_suffix('.tmp')
        temporary.write_text(json.dumps({k:secrets.token_hex(32) for k in
            ['coreanalytics_app','coreanalytics_pipeline_worker','studio_directory','postgres','vault','reader','bridge','preview']}))
        temporary.replace(private)
    keys=json.loads(private.read_text())
    for f in ['vault','reader','preview','bridge']:
        (path/(f+'.key')).write_text(keys[f]+'\n')
    ca=path/'pg-ca.crt'
    if not ca.exists() or not (path/'server.key').exists():
        docker('run','--pull=never','--rm','--network','none','-v',str(path)+':/cert','postgres:16','sh','-ec',
           'openssl req -x509 -newkey rsa:3072 -keyout /cert/server.key -out /cert/pg-ca.crt -nodes -days 365 -subj /CN=postgres-db -addext subjectAltName=DNS:postgres-db 2>/dev/null; chmod 644 /cert/pg-ca.crt')
    services={'postgres-db':dict(image='postgres:16',networks=['private'],restart='unless-stopped',
        environment=dict(POSTGRES_PASSWORD=keys['postgres'],POSTGRES_DB='coreanalytics'),
        volumes=['pg:/var/lib/postgresql/data',str(ca)+':/pg-ca.crt:ro',str(path/'server.key')+':/tls.key:ro'],
        entrypoint=['sh','-ec','install -m 0600 -o postgres -g postgres /tls.key /tmp/tls.key; exec docker-entrypoint.sh postgres -c ssl=on -c ssl_cert_file=/pg-ca.crt -c ssl_key_file=/tmp/tls.key -c shared_buffers=24MB'])}
    base=['voice-auth','studio-worker','studio-scheduler','parquet-reader','historical-validation-worker','dataset-health-worker','dataset-health-reader']
    if shared_tenant:
        base.remove('studio-scheduler')
    services.update(service_templates(slot,path,keys,base))
    project=dict(services=services,networks={'private':{'internal':True},'bridge':{'external':True,'name':'ca-local-studio-bridge'}},
                 volumes={x:{} for x in ('pg','parquet','audit')})
    if shared_tenant:
        shared.configure(slot,tenant,keys,project)
    manifest=path/'compose.json'
    temp_manifest=path/"compose-stage.json"
    temp_manifest.write_text(json.dumps(project))
    temp_manifest.replace(manifest)
    def compose(*args):
        return docker('compose','-p',path.name,'-f',str(manifest),*args)
    if shared_tenant:
        shared.reader_pool.resources(slot)
        shared.attach(path.name+'_private')
    else:
        compose('up','-d','--pull','never','postgres-db')
        pg=path.name+'-postgres-db-1'
        for i in range(50):
            if docker('exec',pg,'pg_isready','-h','127.0.0.1','-U','postgres','-d','coreanalytics',check=False).endswith('accepting connections'):
                break
            time.sleep(1)
        if not docker('exec',pg,'psql','-qAt','-U','postgres','-d','coreanalytics','-c',"SELECT to_regclass('public.studio_binding')"):
            bootstrap(path,keys)
    docker('run','--pull=never','--rm','--network','none','-v',path.name+'_parquet:/pq','-v',path.name+'_audit:/audit','postgres:16',
           'sh','-ec','chmod 700 /pq /audit; chown 185:185 /pq /audit')
    if shared_tenant:
        shared.verify(slot,tenant)
    else:
        compose('up','-d','--pull','never')
        wait_api(path)
    temporary=BRIDGE/(slot.hex+'.tmp')
    temporary.write_text(keys['bridge'])
    temporary.replace(BRIDGE/slot.hex)
    print('Local instance',slot,flush=True)


def wait_api(path):
    for attempt in range(35):
        result=docker('exec',path.name+'-voice-auth-1','python','-c',
             "import socket; s=socket.socket();s.settimeout(1);print('ready' if not s.connect_ex(('127.0.0.1',5001)) else 'waiting')",check=False)
        if result=='ready':break
        time.sleep(1)
    else:raise SystemExit('Tenant API unavailable. No assignment.')

if __name__=='__main__':
    parser=argparse.ArgumentParser()
    parser.add_argument('--update',type=uuid.UUID,help='Reapply one instance')
    parser.add_argument('--existing',action='store_true',help='Provision organizations with empty initial catalogs')
    args=parser.parse_args()
    prepare()
    if args.update:
        if not sql(f"SELECT slot FROM ca_saas.studio_instance WHERE slot='{args.update}' AND state='ready'"):raise SystemExit('Unknown or pending instance')
        build(args.update)
    if args.existing:
        for tenant in sql("""SELECT id FROM ca_saas.organization o WHERE modules && ARRAY['Data Studio','Dashboards']
            AND NOT EXISTS(SELECT FROM ca_saas.studio_instance WHERE tenant=o.id)""").splitlines():
            org=uuid.UUID(tenant)
            if sql(f"SELECT EXISTS(SELECT FROM ca_tenant_{org.hex}.studio_asset) OR EXISTS(SELECT FROM ca_tenant_{org.hex}.dashboard)")!='f':
                print('Kept existing catalog intact',org);continue
            slot=uuid.uuid4()
            assigned=sql(f"""BEGIN;
                LOCK TABLE ca_tenant_{org.hex}.studio_asset,ca_tenant_{org.hex}.dashboard IN SHARE MODE;
                INSERT INTO ca_saas.studio_instance(slot,tenant,deployment,state)
                SELECT '{slot}','{org}','shared','queued'
                 WHERE NOT EXISTS(SELECT FROM ca_tenant_{org.hex}.studio_asset)
                   AND NOT EXISTS(SELECT FROM ca_tenant_{org.hex}.dashboard)
                ON CONFLICT(tenant) DO NOTHING RETURNING tenant;
                COMMIT;""")
            if assigned:
                print('Queued shared Studio',org)
