"""Shared local PostgreSQL and API plane; per-organization database and workers."""
import json
import re
import secrets
import time
from uuid import UUID

import scheduler_setup as scheduler
import worker_pool
import reader_pool
from local import HERE, ROOT, STATE, check_local, docker, sql

HOME = STATE / 'shared'
SLOTS = HOME / 'slots'
PG = 'ca-studio-shared-postgres-1'
API = 'ca-studio-shared-api-1'
POOL = ROOT/'voice-auth-backend/app/services/core_pg_pool.py'
PROFILE = HERE/'local_profile.py'


def write(path, value):
    tmp = path.with_suffix('.tmp')
    tmp.write_text(value)
    tmp.replace(path)


def psql(query, database='postgres'):
    return docker('exec','-i',PG,'psql','-XqAt','-v','ON_ERROR_STOP=1','-U','postgres','-d',database,
                  data=query.encode())


def setup(scheduler_only=False,readers_only=False):
    check_local()
    SLOTS.mkdir(parents=True,exist_ok=True)
    reader_pool.DEMAND.mkdir(exist_ok=True)
    (HOME/'progress').mkdir(exist_ok=True)
    password=HOME/'postgres.key'
    ca=HOME/'pg-ca.crt'
    if not password.exists():
        if docker('volume','ls','-q','--filter','name=^ca-studio-shared_pg$'):
            raise RuntimeError('Missing shared cluster credentials')
        write(password,secrets.token_hex(32))
    if not ca.exists() or not (HOME/'server.key').exists():
        docker('run','--pull=never','--rm','--network','none','-v',str(HOME)+':/cert','postgres:16','sh','-ec',
           'openssl req -x509 -newkey rsa:3072 -keyout /cert/server.key -out /cert/pg-ca.crt -nodes -days 365 -subj /CN=postgres-db -addext subjectAltName=DNS:postgres-db 2>/dev/null; chmod 644 /cert/pg-ca.crt')
    pg = dict(image='postgres:16',restart='unless-stopped',
         networks={'sql':{'aliases':['postgres-db']}},
         environment=dict(POSTGRES_PASSWORD_FILE='/password'),
         volumes=['pg:/var/lib/postgresql/data',str(password)+':/password:ro',str(ca)+':/pg-ca.crt:ro',str(HOME/'server.key')+':/tls.key:ro'],
         entrypoint=['sh','-ec','install -m 0600 -o postgres -g postgres /tls.key /tmp/tls.key; exec docker-entrypoint.sh postgres -c ssl=on -c ssl_cert_file=/pg-ca.crt -c ssl_key_file=/tmp/tls.key -c shared_buffers=64MB -c max_connections=100'])
    api = dict(image='coreanalytics-voice-auth:presentation-local',restart='unless-stopped',platform='linux/amd64',
         entrypoint=['python','/app/shared_api.py'],command=[],security_opt=['no-new-privileges:true'],
         networks={'sql':{},'bridge':{'aliases':['studio-shared']}},
         environment={'PYTHONDONTWRITEBYTECODE':'1'},
         volumes=[str(reader_pool.DEMAND)+':/run/reader-demand',
            str(HERE/'reader_proxy.py')+':/app/reader_proxy.py:ro',str(SLOTS)+':/run/slots:ro',str(HOME/'progress')+':/run/progress:ro',str(ca)+':/run/studio/pg-ca.crt:ro',
            str(HERE/'service.py')+':/app/tenant_service.py:ro',str(HERE/'shared_api.py')+':/app/shared_api.py:ro',
            str(PROFILE)+':/app/local_profile.py:ro',str(POOL)+':/app/app/services/core_pg_pool.py:ro'])
    manifest=HOME/'compose.json'
    write(manifest,json.dumps(dict(services=dict(postgres=pg,api=api,scheduler=scheduler.service(ca)),volumes={'pg':{}},
        networks={'sql':{'internal':True},'bridge':{'external':True,'name':'ca-local-studio-bridge'}})))
    docker('compose','-p','ca-studio-shared','-f',str(manifest),'up','-d','--pull','never',
           *(['--no-deps','scheduler'] if scheduler_only else ['--no-deps','api'] if readers_only else []))
    for _ in range(60):
        if 'accepting connections' in docker('exec',PG,'pg_isready','-h','127.0.0.1','-U','postgres',check=False):
            break
        time.sleep(1)
    else:
        raise RuntimeError('Shared PostgreSQL unavailable')
    if not readers_only:
        psql('REVOKE ALL ON DATABASE postgres,template1 FROM PUBLIC;')
    # Restore private network attachments when a new image replaces the API.
    for row in sql("""SELECT slot,tenant FROM ca_saas.studio_instance
        WHERE deployment='shared' AND state='ready' AND tenant IS NOT NULL""").splitlines():
        slot, tenant = map(UUID, row.split('|'))
        attach('unified'+slot.hex+'_private')
        if not readers_only:
            scheduler.migrate_ready(slot, tenant)
            worker_pool.adopt(slot,tenant)
        if not scheduler_only:
            reader_pool.adopt(slot,tenant)
    if not readers_only:
        scheduler.sync()


def attach(network):
    if docker('network','inspect','--format','{{.Internal}}',network)!='true':
        raise RuntimeError('Private network required')
    for target, options in [(PG,['--alias','postgres-db']), (API,[])]:
        networks = json.loads(docker('inspect','--format','{{json .NetworkSettings.Networks}}',target))
        if network not in networks:
            docker('network','connect',*options,network,target)


def database(slot, tenant, keys):
    from local import schema
    db='studio_'+slot.hex
    roles = {'coreanalytics_app':'app_'+slot.hex,'coreanalytics_pipeline_worker':'worker_'+slot.hex,
             'studio_directory':'directory_'+slot.hex}
    if not psql(f"SELECT 1 FROM pg_database WHERE datname='{db}'"):
        psql(f'CREATE DATABASE {db} WITH TEMPLATE template0 CONNECTION LIMIT 28;')
    psql(f'REVOKE ALL ON DATABASE {db} FROM PUBLIC;')
    if not psql("SELECT to_regclass('public.studio_binding')",db):
        ddl, suffix, base = schema(keys)
        names = set(base)-set(roles)
        prefix = 'BEGIN; CREATE EXTENSION pgcrypto;\n'
        for name in sorted(names):
            prefix+=f"DO $$ BEGIN IF NOT EXISTS(SELECT FROM pg_roles WHERE rolname='{name}') THEN CREATE ROLE {name} NOLOGIN; END IF; END $$;\n"
        for logical,role in roles.items():
            prefix+=f"CREATE ROLE {role} LOGIN PASSWORD '{keys[logical]}' CONNECTION LIMIT 16;\n"
            prefix+=f"GRANT CONNECT ON DATABASE {db} TO {role};\n"
        # Adapt explicit database and session_user checks in the copied routines
        # as well as GRANT statements. Never interpolate tenant names.
        body = (ddl+'\n'+suffix).replace("'coreanalytics'",f"'{db}'")
        for name,role in roles.items():
            body=re.sub(r'\b'+name+r'\b',role,body)
        psql(prefix+body+f"\nINSERT INTO public.studio_binding VALUES(1,'{tenant}'); COMMIT;",db)
    if psql('SELECT tenant FROM public.studio_binding WHERE singleton=1',db)!=str(tenant):
        raise RuntimeError('Unexpected database binding')
    if psql(f"""SELECT count(*) FROM pg_database d CROSS JOIN pg_roles r
         WHERE r.rolname IN ('{roles['coreanalytics_app']}','{roles['coreanalytics_pipeline_worker']}','{roles['studio_directory']}')
         AND d.datallowconn AND d.datname<>'{db}' AND has_database_privilege(r.oid,d.oid,'CONNECT')""")!='0':
        raise RuntimeError('Unexpected cross-database privilege')


def configure(slot,tenant,keys,project):
    database(slot,tenant,keys)
    scheduler.prepare_slot(slot,tenant)
    services=project['services']
    del services['postgres-db']
    env=services.pop('voice-auth')['environment']
    del project['networks']['bridge']
    folder=SLOTS/slot.hex
    folder.mkdir(exist_ok=True)
    progress=HOME/'progress'/slot.hex
    progress.mkdir(exist_ok=True)
    directory='/run/slots/'+slot.hex
    for filename in ('vault','preview','reader','bridge'):
        write(folder/(filename+'.key'),keys[filename]+'\n')
    reader_pool.enable(env)
    env.update(CA_SHARED_SLOT=slot.hex,
        STUDIO_PIPELINE_PROGRESS_ROOT='/run/progress/'+slot.hex,
        STUDIO_PARQUET_READER_TOKEN_FILE=directory+'/reader.key',
        C1_STUDIO_CONNECTION_VAULT_KEY_FILE=directory+'/vault.key',
        C1_STUDIO_PREVIEW_KEY_FILE=directory+'/preview.key')
    write(folder/'tenant',str(tenant))
    write(folder/'api.json',json.dumps(env))
    configure_workers(project,slot,tenant,progress,HOME/'pg-ca.crt')
    reader_pool.configure(project,slot,tenant)


def configure_workers(project,slot,tenant,progress,ca):
    services = project['services']
    for name in worker_pool.LIMITS:
        service = services[name]
        service['environment']['CA_SHARED_SLOT']=slot.hex
        reader = name in ('historical-validation-worker','dataset-health-worker')
        root='/opt/reader/' if reader else '/app/'
        library=root if reader else root+'app/services/'
        mounts = [m for m in service['volumes'] if ':/run/studio/pg-ca.crt:' not in m]
        mounts += [str(ca)+':/run/studio/pg-ca.crt:ro',
                   str(PROFILE)+':'+root+'local_profile.py:ro',str(POOL)+':'+library+'core_pg_pool.py:ro']
        if reader:
            mounts.append(str(ROOT/'data-studio-worker/reader/historical_validation_main.py')+':/opt/reader/historical_validation_main.py:ro')
        else:
            mounts.append(str(POOL.parent/'studio_native_pipeline_worker_main.py')+':'+library+'studio_native_pipeline_worker_main.py:ro')
        if name=='studio-worker':
            mounts += [str(ROOT/'data-studio-worker/app/batch_progress.py')+':/opt/studio-worker/app/batch_progress.py:ro',
                       str(progress)+':/var/lib/coreanalytics/parquet/.progress']
        service['volumes']=mounts
    worker_pool.configure(project,slot,tenant)


def verify(slot,tenant):
    worker_pool.check_workers(slot,STATE/('unified'+slot.hex)/'compose.json')
    reader_pool.verify(slot,tenant,STATE/('unified'+slot.hex)/'compose.json')
    containers=[API,PG,scheduler.SCHEDULER]
    for _ in range(30):
        if docker('inspect','--format','{{.State.Status}}',*containers).splitlines()==['running']*len(containers):
            break
        time.sleep(1)
    else:
        raise RuntimeError('Studio services unavailable')
    docker('exec','-i',API,'python','-',slot.hex,str(tenant),data=b"""
import json, sys, pathlib, socket, psycopg
slot,tenant=sys.argv[1:]
cfg=json.loads((pathlib.Path('/run/slots')/slot/'api.json').read_text())
for role,pw in [('app_', 'CORE_IDENTITY_PG_PASSWORD'),('directory_', 'DIRECTORY_PASSWORD')]:
    with psycopg.connect(host='postgres-db',dbname='studio_'+slot,user=role+slot,
            password=cfg[pw],sslmode='verify-full',sslrootcert='/run/studio/pg-ca.crt',connect_timeout=4) as con:
        if role=='directory_' and str(con.execute('SELECT tenant FROM public.studio_binding').fetchone()[0])!=tenant:
            raise RuntimeError('Invalid binding')
if not cfg.get('CA_READER_POOL') or not pathlib.Path('/run/reader-demand').is_dir():
    raise RuntimeError('Reader pool missing')
""")
    docker('exec','coreanalyticsv2-voice-auth-1','python','-c',
           "import socket; socket.create_connection(('studio-shared',5001),4).close()")


if __name__=='__main__':
    import argparse
    from local import prepare
    parser = argparse.ArgumentParser()
    group=parser.add_mutually_exclusive_group()
    group.add_argument('--scheduler-only',action='store_true')
    group.add_argument('--readers-only',action='store_true')
    args = parser.parse_args()
    if not args.scheduler_only and not args.readers_only:
        prepare()
    setup(scheduler_only=args.scheduler_only,readers_only=args.readers_only)
