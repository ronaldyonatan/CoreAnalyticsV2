"""Two disposable Studio databases on an isolated tmpfs PostgreSQL. No live assignments."""
import json
from contextlib import ExitStack
import secrets
import tempfile
import time
from pathlib import Path
from unittest.mock import patch
from uuid import UUID, uuid4

import shared
import scheduler_setup
from local import HERE, STATE, ROOT, check_local, docker


def fixture(actor):
    # Same schedule and target IDs in both databases, different owners.
    return f"""
    INSERT INTO ca_identity.user_account(user_id,username,display_name) VALUES('{actor}','qa','Scheduler QA');
    INSERT INTO ca_identity.user_group(group_id,group_code,group_name) VALUES('{actor}','QA','QA');
    INSERT INTO ca_identity.user_group_member(group_id,user_id) VALUES('{actor}','{actor}');
    INSERT INTO ca_identity.group_menu_access(group_id,menu_id,can_view)
      SELECT '{actor}',menu_id,true FROM ca_identity.menu WHERE menu_code='DATA_STUDIO';
    INSERT INTO ca_studio.object_catalog(object_type,object_id,object_name,object_status) VALUES
      ('PIPELINE','00000000-0000-0000-0000-000000000080','Fixed fixture','NATIVE_DRAFT'),
      ('SCHEDULE','00000000-0000-0000-0000-0000000000ac','Daily QA','NATIVE_SCHEDULE');
    INSERT INTO ca_studio.object_owner(object_type,object_id,owner_user_id)
      SELECT object_type,object_id,'{actor}' FROM ca_studio.object_catalog;
    INSERT INTO ca_studio.object_document(object_type,object_id,version,document)
      VALUES('PIPELINE','00000000-0000-0000-0000-000000000080',1,
        '{{"source":"POSTGRES_NATIVE","definition_state":"NATIVE_EXECUTABLE",
          "definition":{{"graph":{{"sources":[{{"kind":"fixed"}}],"outputs":[]}}}}}}');
    INSERT INTO ca_studio.scheduler_state(schedule_id,target_type,target_id,schedule_definition,enabled,next_fire_at)
      VALUES('00000000-0000-0000-0000-0000000000ac','PIPELINE','00000000-0000-0000-0000-000000000080',
             '{{"frequency":"DAILY","time_of_day":"07:00","pipeline_version":1}}',true,now()-interval '1 minute');
    """


PRELUDE = """
import json, psycopg, sys, threading, time
from concurrent.futures import ThreadPoolExecutor
import shared_scheduler as s

profiles = json.load(sys.stdin)
a,b = profiles
pa,pb = profiles.values()
"""
TEST = PRELUDE + """
for slot, other in [(a,b),(b,a)]:
    account = profiles[slot]
    s.poll(slot,account,check=True)
    try:
        s.poll(slot,dict(account,tenant=profiles[other]['tenant']))
    except psycopg.errors.RaiseException:
        pass
    else:
        raise AssertionError('Binding mismatch accepted')
    with s.connect(slot,account['password']) as db:
        for query in ['SELECT * FROM ca_studio.job_run','SELECT ca_studio.c1_native_schedule_tick()']:
            try:
                db.execute(query)
            except psycopg.errors.InsufficientPrivilege:
                pass
            else:
                raise AssertionError('Scheduler has excess privileges')
        try:
            psycopg.connect(host='postgres-db',user='scheduler_'+slot,password=account['password'],
                dbname='studio_'+other,sslmode='verify-full',sslrootcert='/run/studio/pg-ca.crt').close()
        except psycopg.OperationalError as exc:
            assert 'permission denied for database' in str(exc)
        else:
            raise AssertionError('Cross-tenant login')
print('PASS TLS, restricted role, tenant binding and cross-database denial')
# Roll back a real tick and ensure it can be dispatched again.
with s.connect(a,pa['password']) as db:
    with db.transaction(force_rollback=True):
        assert db.execute('SELECT public.studio_poll(%s,false)',(pa['tenant'],)).fetchone()==('QUEUED',)
with ThreadPoolExecutor(4) as pool:
    list(pool.map(lambda slot:s.poll(slot,profiles[slot]),[a,b,a,b]))
"""


def exercise(folder,workers=False):
    for _ in range(60):
        if 'accepting connections' in docker('exec',shared.PG,'pg_isready','-h','127.0.0.1','-U','postgres',check=False):
            break
        time.sleep(1)
    else:
        raise RuntimeError('Temporary PostgreSQL unavailable')
    shared.psql('REVOKE ALL ON DATABASE postgres,template1 FROM PUBLIC;')
    # Run the actual signup trigger on the temporary cluster. Only the directory
    # table and roles needed for that trigger are synthesized.
    migration = (ROOT/'voice-auth-backend/migrations/140_local_studio_bridge.sql').read_text()
    shared.psql("""
        CREATE SCHEMA ca_saas;
        CREATE TABLE ca_saas.organization(id uuid PRIMARY KEY);
        CREATE ROLE coreanalytics_app;
        CREATE ROLE coreanalytics_pipeline_worker;
        CREATE ROLE ca_local_provisioner;
    """ + migration.split('CREATE OR REPLACE FUNCTION ca_saas.local_studio_context')[0] + """
        COMMIT;
        INSERT INTO ca_saas.organization VALUES(gen_random_uuid()),(gen_random_uuid());
    """)
    profiles = {}
    worker_keys = {}
    for row in shared.psql("SELECT slot,tenant FROM ca_saas.studio_instance WHERE state='queued' AND deployment='shared' ORDER BY slot").splitlines():
        slot, tenant = map(UUID,row.split('|'))
        keys = {key:secrets.token_hex(32) for key in ('coreanalytics_app','coreanalytics_pipeline_worker',
                                                      'studio_directory','preview','scheduler')}
        shared.database(slot,tenant,keys)
        scheduler_setup.install(slot,tenant,keys['scheduler'])
        worker_keys[slot.hex] = keys['coreanalytics_pipeline_worker']
        shared.psql(fixture(tenant),'studio_'+slot.hex)
        profiles[slot.hex] = dict(tenant=str(tenant),password=keys['scheduler'])
        profile = folder/('unified'+slot.hex)
        profile.mkdir()
        (profile/'scheduler.key').write_text(keys['scheduler'])
    a,b = profiles
    registry = folder/'scheduler'
    registry.mkdir()
    active = registry/'active.json'
    active.write_text('{}')
    with patch.multiple(scheduler_setup, sql=shared.psql, STATE=folder, FOLDER=registry, REGISTRY=active):
        assert not scheduler_setup.sync()
        shared.psql(f"UPDATE ca_saas.studio_instance SET state='ready' WHERE slot='{UUID(a)}'")
        assert list(scheduler_setup.sync())==[a]
        shared.psql("UPDATE ca_saas.studio_instance SET state='ready'")
        scheduler_setup.sync()
        assert json.loads(active.read_text())==profiles
        shared.psql(f"UPDATE ca_saas.studio_instance SET deployment='dedicated' WHERE slot='{UUID(b)}'")
        assert list(scheduler_setup.sync())==[a]
        shared.psql("UPDATE ca_saas.studio_instance SET deployment='shared'")
        profiles = scheduler_setup.sync()
    print('PASS automatic signup assignments and ready-only shared scheduler registration')
    def run(code):
        return docker('run','-i','--rm','--pull=never','--platform','linux/amd64',
            '--network','container:'+shared.PG,'-e','PGHOSTADDR=127.0.0.1','--read-only','--tmpfs','/tmp',
            '--cap-drop=ALL','-v',str(folder/'pg-ca.crt')+':/run/studio/pg-ca.crt:ro',
            '-v',str(HERE/'shared_scheduler.py')+':/app/shared_scheduler.py:ro','-w','/app',
            '--entrypoint','python','coreanalytics-studio-scheduler:pg-pool-local',
            '-B','-c',code,data=json.dumps(profiles).encode())
    def verify(slot,count):
        tenant = profiles[slot]['tenant']
        assert shared.psql(f"""SELECT (SELECT count(*) FROM ca_studio.job_run)={count}
          AND (SELECT count(*) FROM ca_studio.schedule_dispatch d JOIN ca_studio.job_run j USING(run_id)
                WHERE d.result_code='QUEUED' AND j.run_status='QUEUED' AND j.requested_by='{tenant}')={count}
          AND (SELECT next_fire_at>now() FROM ca_studio.scheduler_state)
        """,'studio_'+slot)=='t'
    print(run(TEST))
    for slot in profiles:
        verify(slot,1)
        shared.psql("UPDATE ca_studio.scheduler_state SET next_fire_at=now()-interval '5 seconds'",'studio_'+slot)
    print('PASS rollback, concurrent polls, one queued job per organization')
    loop = """
from pathlib import Path
s.REGISTRY = Path('/tmp/registry')
s.REGISTRY.write_text(json.dumps(profiles))
stop = threading.Event()
threading.Timer(2,stop.set).start()
s.serve(stop)
"""
    print(run(PRELUDE+"pa['password']='bad-test-secret'\n"+loop))
    assert shared.psql('SELECT count(*) FROM ca_studio.job_run','studio_'+a)=='1'
    verify(b,2)
    print(run(PRELUDE+loop))
    for slot in profiles:
        verify(slot,2)
    print('PASS failing tenant isolated, pending job resumed after restart, no duplicate')


    if workers:
        from check_pool import exercise_workers
        with ExitStack() as stack:
            exercise_workers(folder,profiles,worker_keys,run,PRELUDE,stack)


def main(workers=False):
    check_local()
    shared.PG = 'ca-qa5c-'+uuid4().hex
    with tempfile.TemporaryDirectory(dir=STATE) as tmp, ExitStack() as network:
        mode='none'
        if workers:
            mode=shared.PG+'-sql'
            docker('network','create','--internal',mode)
            network.callback(docker,'network','rm',mode)
        folder = Path(tmp)
        docker('run','--rm','--pull=never','--network','none','-v',tmp+':/cert','postgres:16','sh','-ec',
            'openssl req -x509 -newkey rsa:2048 -keyout /cert/key -out /cert/pg-ca.crt -nodes -days 1 -subj /CN=postgres-db 2>/dev/null; chmod 644 /cert/pg-ca.crt')
        container = docker('run','-d','--rm','--pull=never','--network',mode,'--name',shared.PG,
            '-e','POSTGRES_INITDB_ARGS=--auth-host=scram-sha-256','--tmpfs','/var/lib/postgresql/data:rw','-v',tmp+':/cert:ro','--entrypoint','sh','postgres:16','-ec',
            'export POSTGRES_PASSWORD=$(openssl rand -hex 32); install -m 0600 -o postgres -g postgres /cert/key /tmp/tls.key; exec docker-entrypoint.sh postgres -c ssl=on -c ssl_cert_file=/cert/pg-ca.crt -c ssl_key_file=/tmp/tls.key')
        try:
            exercise(folder,workers)
        finally:
            docker('stop',container)


if __name__=='__main__':
    import sys
    main('--workers' in sys.argv)
