"""Local provisioning for the trusted scheduler. No API, vault or pipeline credentials."""
import fcntl
import json
import re
import secrets
import time
from uuid import UUID

from local import HERE, STATE, docker, sql

SCHEDULER = 'ca-studio-shared-scheduler-1'
FOLDER = STATE/'shared'/'scheduler'
REGISTRY = FOLDER/'active.json'


def service(ca):
    FOLDER.mkdir(exist_ok=True)
    if not REGISTRY.exists():
        REGISTRY.write_text('{}')
    return dict(image='coreanalytics-studio-scheduler:pg-pool-local', platform='linux/amd64',
        restart='unless-stopped', networks=['sql'], labels={'local.coreanalytics.dispatch':'5d'}, read_only=True, cap_drop=['ALL'],
        security_opt=['no-new-privileges:true'], tmpfs=['/tmp:size=4m,mode=1777'],
        entrypoint=['python','-B','/app/shared_scheduler.py'],command=[],
        volumes=[str(FOLDER)+':/run/scheduler:ro',str(ca)+':/run/studio/pg-ca.crt:ro',
                 str(HERE/'shared_scheduler.py')+':/app/shared_scheduler.py:ro'],
        healthcheck=dict(test=['CMD','python','-B','-c',
            "import time,os; assert time.time()-os.stat('/tmp/scheduler-live').st_mtime < 30"],
            interval='15s',timeout='5s',retries=3))


def install(slot, tenant, password):
    from shared import psql
    db, role = 'studio_'+slot.hex, 'scheduler_'+slot.hex
    if not re.fullmatch('[0-9a-f]{64}', password):
        raise ValueError('Invalid scheduler secret')
    # The login can request one tick only in the database bound at provisioning.
    # Never expose the native table contents or the run IDs to the poller.
    psql(f"""
BEGIN;
DO $$ BEGIN
    IF NOT EXISTS (SELECT 1 FROM public.studio_binding WHERE singleton=1 AND tenant='{tenant}')
        OR current_database()<>'{db}' THEN RAISE EXCEPTION 'Invalid binding'; END IF;
    IF NOT EXISTS(SELECT FROM pg_roles WHERE rolname='{role}') THEN
        CREATE ROLE {role} LOGIN PASSWORD '{password}' CONNECTION LIMIT 3;
    END IF;
    IF EXISTS(SELECT FROM pg_roles r WHERE r.rolname='{role}' AND
         (r.rolsuper OR r.rolcreatedb OR r.rolcreaterole OR r.rolbypassrls
          OR EXISTS(SELECT FROM pg_auth_members WHERE member=r.oid)
          OR EXISTS(SELECT FROM pg_database d WHERE d.datallowconn AND d.datname<>'{db}'
             AND has_database_privilege(r.oid,d.oid,'CONNECT')))) THEN
        RAISE EXCEPTION 'Unexpected scheduler privileges';
    END IF;
END $$;
GRANT CONNECT ON DATABASE {db} TO {role};
GRANT USAGE ON SCHEMA public TO {role};
CREATE OR REPLACE FUNCTION public.studio_poll(expected uuid, probe boolean)
RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $poll$
DECLARE event jsonb;
BEGIN
    IF session_user<>'{role}' OR current_database()<>'{db}' OR expected IS DISTINCT FROM '{tenant}'::uuid
       OR NOT EXISTS(SELECT FROM public.studio_binding WHERE singleton=1 AND tenant=expected) THEN
        RAISE EXCEPTION 'Invalid scheduler binding';
    END IF;
    IF probe THEN RETURN 'READY'; END IF;
    event := ca_studio.c1_native_schedule_tick();
    IF event->>'has_event'='false' THEN RETURN 'IDLE'; END IF;
    IF event->>'has_event'='true' AND event->>'result' IN
          ('QUEUED','SKIPPED_BUSY','ACCESS_REVOKED','INVALID_SCHEDULE') THEN RETURN event->>'result'; END IF;
    RAISE EXCEPTION 'Invalid tick result';
END $poll$;
REVOKE ALL ON FUNCTION public.studio_poll(uuid,boolean) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.studio_poll(uuid,boolean) TO {role};
{(HERE/'pool.sql').read_text().replace('@slot@',slot.hex).replace('@tenant@',str(tenant))}
COMMIT;
""",db)


def prepare_slot(slot, tenant):
    folder = STATE/('unified'+slot.hex)
    secret = folder/'scheduler.key'
    if not secret.exists():
        with secret.open('x') as f:
            f.write(secrets.token_hex(32))
    password = secret.read_text()
    install(slot, tenant, password)
    docker('exec','-i',SCHEDULER,'python','-B','-c',
        'import sys,json,shared_scheduler as s; s.poll(sys.argv[1],json.load(sys.stdin),check=True)',
        slot.hex, data=json.dumps(dict(tenant=str(tenant),password=password)).encode())


def sync():
    # Re-read after locking so an older registry can never supersede a new signup.
    with (FOLDER.parent/'scheduler.lock').open('a') as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        profiles = {}
        for row in sql("""SELECT i.slot,i.tenant FROM ca_saas.studio_instance i
            JOIN ca_saas.organization o ON o.id=i.tenant
            WHERE i.state='ready' AND i.deployment='shared' ORDER BY i.slot""").splitlines():
            slot, tenant = map(UUID, row.split('|'))
            secret = STATE/('unified'+slot.hex)/'scheduler.key'
            if secret.exists():
                profiles[slot.hex] = dict(tenant=str(tenant),password=secret.read_text())
        content = json.dumps(profiles)
        if REGISTRY.read_text()!=content:
            tmp = REGISTRY.with_suffix('.tmp')
            tmp.write_text(content)
            tmp.replace(REGISTRY)
        return profiles


def migrate_ready(slot, tenant):
    project = 'unified'+slot.hex
    manifest = STATE/project/'compose.json'
    config = json.loads(manifest.read_text())
    prepare_slot(slot, tenant)
    if slot.hex not in sync():
        raise RuntimeError('Scheduler assignment changed')
    for _ in range(30):
        if docker('exec', SCHEDULER, 'sh', '-c',
                  'test -f /tmp/ok-'+slot.hex+' && echo ready',check=False)=='ready':
            break
        time.sleep(1)
    else:
        raise RuntimeError('Scheduler did not complete initial poll')
    # Stop only the previous shared tenant poller. Retain its container for rollback.
    ids = docker('ps','-q','--filter','label=com.docker.compose.project='+project,
                 '--filter','label=com.docker.compose.service=studio-scheduler').splitlines()
    if ids:
        docker('stop',*ids)
    if config['services'].pop('studio-scheduler',None):
        tmp = manifest.with_suffix('.tmp')
        tmp.write_text(json.dumps(config))
        tmp.replace(manifest)
