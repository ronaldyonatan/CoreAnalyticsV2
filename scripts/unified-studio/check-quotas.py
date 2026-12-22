"""Admission races on a disposable offline PostgreSQL. No registered tenant is modified."""
from concurrent.futures import ThreadPoolExecutor
from uuid import uuid4
import time

from local import docker, check_local, ROOT

check_local()
pg = docker('run','--rm','--pull=never','--network','none','--tmpfs','/var/lib/postgresql/data',
            '-d','--entrypoint','sh','postgres:16','-ec',
            'export POSTGRES_PASSWORD=$(openssl rand -hex 32); exec docker-entrypoint.sh postgres')


def run(statement):
    return docker('exec','-i',pg,'psql','-XqAt','-v','ON_ERROR_STOP=1','-U','postgres',data=statement.encode())


def migration(number):
    return next((ROOT/'voice-auth-backend/migrations').glob(str(number)+'_*.sql')).read_text()


try:
    for _ in range(60):
        if 'accepting connections' in docker('exec',pg,'pg_isready','-h','127.0.0.1',check=False):
            break
        time.sleep(1)
    a,b = uuid4(),uuid4()
    run('CREATE ROLE coreanalytics_app; CREATE ROLE coreanalytics_pipeline_worker; CREATE ROLE ca_local_provisioner;'
        +migration(133)+'ALTER TABLE ca_saas.membership ADD COLUMN enabled boolean NOT NULL DEFAULT true;'
        +migration(140).split('CREATE OR REPLACE FUNCTION ca_saas.local_studio_context')[0]
        +'COMMIT;'+migration(141)+migration(142)+migration(142))
    run(f"""SET ROLE coreanalytics_app;
      INSERT INTO ca_saas.organization(id,slug,name,settings,modules) VALUES
        ('{a}','test-a','A','{{}}','{{Dashboards}}'), ('{b}','test-b','B','{{}}','{{Dashboards}}');
      INSERT INTO ca_saas.account(email,full_name,password_hash)
        SELECT i||'@example.org','Demo','demo' FROM generate_series(1,10) i;
      INSERT INTO ca_saas.membership(account_id,org_id,role)
        SELECT id,'{a}','Member' FROM ca_saas.account ORDER BY email LIMIT 4;""")

    def admit(i):
        return run(f"""SET ROLE coreanalytics_app;
        DO $$ BEGIN
            INSERT INTO ca_saas.membership(account_id,org_id,role)
            SELECT id,'{a}','Member' FROM ca_saas.account WHERE email='{i}@example.org';
            PERFORM pg_sleep(.2);
        EXCEPTION WHEN SQLSTATE 'P5401' THEN NULL; END $$;""")

    with ThreadPoolExecutor(5) as executor:
        list(executor.map(admit,range(5,10)))
    assert run(f"SELECT members FROM ca_saas.platform_overview WHERE id='{a}'")=='5'
    print('PASS five competing admissions, one free seat')
    run(f"""SET ROLE coreanalytics_app;
        INSERT INTO ca_saas.membership(account_id,org_id,role)
            SELECT id,'{b}','Member' FROM ca_saas.account LIMIT 1;
        INSERT INTO ca_saas.membership(account_id,org_id,role,enabled)
            SELECT id,'{a}','Member',false FROM ca_saas.account WHERE email='4@example.org';
        DO $$ BEGIN
            UPDATE ca_saas.membership SET enabled=true WHERE org_id='{a}' AND NOT enabled;
            RAISE EXCEPTION 'Reactivation exceeded quota';
        EXCEPTION WHEN SQLSTATE 'P5401' THEN NULL; END $$;
        DO $$ BEGIN
            INSERT INTO ca_saas.invitation VALUES('{a}','new@example.org','Member','test',now());
            RAISE EXCEPTION 'Invitation exceeded quota';
        EXCEPTION WHEN SQLSTATE 'P5401' THEN NULL; END $$;
        UPDATE ca_saas.membership SET enabled=false WHERE org_id='{a}' AND account_id=(
            SELECT id FROM ca_saas.account WHERE email='1@example.org');
        UPDATE ca_saas.membership SET enabled=true WHERE org_id='{a}' AND account_id=(
            SELECT id FROM ca_saas.account WHERE email='4@example.org');
        INSERT INTO ca_saas.plan_history(org_id,revision,plan,seats,gib,changed_by)
            VALUES('{a}',1,'Team',6,42,gen_random_uuid());
        UPDATE ca_saas.membership SET enabled=true WHERE org_id='{a}' AND NOT enabled;""")
    assert run("SELECT members FROM ca_saas.platform_overview ORDER BY slug")=='6\n1'
    print('PASS reactivation, invitations, freeing a seat, plan upgrade and independent quotas')
finally:
    docker('stop',pg)
