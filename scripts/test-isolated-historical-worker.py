"""Run the real worker against a disposable, synthetic PostgreSQL instance."""
import os
import sys
from pathlib import Path
import subprocess
import tempfile
import time
import uuid

ROOT=Path(__file__).resolve().parents[1]
NAME='ca-validation-test-'+uuid.uuid4().hex[:12]

def run(args,*,data=None,check=True):
    result=subprocess.run(args,cwd=ROOT,input=data,stdout=subprocess.PIPE,stderr=subprocess.PIPE,timeout=180)
    if check and result.returncode:
        raise RuntimeError('ISOLATED_TEST_FAILED: '+result.stderr.decode(errors='replace')[-2000:])
    return result

def main():
    if (ROOT/'.env.native-mode').read_text().strip()!='STUDIO_COMPOSE_TARGET=1' or run(['docker','context','show']).stdout.strip()!=b'desktop-linux':
        raise RuntimeError('LOCAL_DOCKER_REQUIRED')
    try:
        run(['docker','run','-d','--rm','--network','none','--name',NAME,'-e','POSTGRES_PASSWORD=fixture-password','postgres:16'])
        for _ in range(40):
            if run(['docker','exec',NAME,'pg_isready','-U','postgres'],check=False).returncode==0: break
            time.sleep(.5)
        else: raise RuntimeError('ISOLATED_POSTGRES_NOT_READY')
        for _ in range(40):
            if run(['docker','exec',NAME,'createdb','-U','postgres','coreanalytics'],check=False).returncode==0: break
            time.sleep(.5)
        else: raise RuntimeError('ISOLATED_DATABASE_NOT_READY')
        schema=(ROOT/'data-studio-worker/reader/tests/historical_isolated_schema.sql').read_text()
        migrations = ROOT/'voice-auth-backend/migrations'
        def source(number):
            path, = migrations.glob(number+'_*.sql')
            return path.read_text()
        def function(number, start, end):
            sql=source(number)
            return sql[sql.index(start):sql.index(end,sql.index(start))+len(end)]
        schema += """
CREATE SCHEMA ca_ea;
CREATE TABLE ca_ea.workspace(id text PRIMARY KEY);
CREATE TABLE ca_studio.native_dataset_archive(dataset_id uuid);
ALTER TABLE ca_studio.object_catalog ADD COLUMN object_name text DEFAULT 'fixture';
CREATE FUNCTION ca_studio.c1_native_stored_snapshot(p_dataset uuid) RETURNS jsonb LANGUAGE sql AS 'SELECT NULL::jsonb';
CREATE FUNCTION ca_studio.c1_native_pipeline_outputs(uuid,uuid,bigint,uuid,text) RETURNS jsonb LANGUAGE sql AS $$
  SELECT '{"success":true,"data":[]}'::jsonb
$$;
"""
        schema += function("070", "CREATE FUNCTION ca_studio.c1_native_dashboard_draft(", "$dashboard$;")
        schema += function("097", "CREATE OR REPLACE FUNCTION ca_studio.c1_native_source_sharing(", "$sharing$;")
        schema += "\n" + source("098")
        migration=run([sys.executable,'scripts/migration-131.py']).stdout
        psql=['docker','exec','-i',NAME,'psql','-q','-X','-U','postgres','-d','coreanalytics','-v','ON_ERROR_STOP=1']
        run(psql,data=schema.encode())
        run(psql,data=migration)
        run(psql,data=migration)  # Resume after a container rollout failure.
        release=os.getenv('TEST_STORAGE')=='loopback-oss'
        candidates=release and os.getenv('TEST_OSS_CANDIDATES')=='1'
        if release:
            # Complete the minimal 1.3.1 schema with the relations referenced by
            # the release installer. Real query/lease RPCs are tested separately
            # by test-local-historical-integration.py on the local app schema.
            run(psql,data=b"""
CREATE TABLE ca_ea.workspace_member(user_id uuid PRIMARY KEY,can_edit boolean);
ALTER TABLE ca_identity.menu ADD COLUMN menu_name text, ADD COLUMN route_key text,
    ADD COLUMN parent_menu_id uuid, ADD COLUMN sort_order int;
CREATE UNIQUE INDEX uq_core_menu_code_ci ON ca_identity.menu(lower(menu_code));
ALTER TABLE ca_identity.group_menu_access ADD COLUMN can_edit boolean, ADD COLUMN can_create boolean,
    ADD COLUMN can_delete boolean, ADD COLUMN created_by text, ADD COLUMN updated_by text, ADD PRIMARY KEY(group_id,menu_id);
INSERT INTO ca_identity.menu VALUES(gen_random_uuid(),'DATA_STUDIO',true);
INSERT INTO ca_identity.menu(menu_id,menu_code,is_active,route_key,parent_menu_id)
 SELECT gen_random_uuid(),'DATA_STUDIO_CONNECTIONS',true,'data_studio',menu_id FROM ca_identity.menu;
CREATE FUNCTION ca_identity.save_group_menu_access(uuid,uuid,uuid[]) RETURNS text LANGUAGE sql AS 'SELECT NULL::text';
CREATE TABLE ca_studio.scheduler_state(target_type text,target_id uuid);
ALTER TABLE ca_studio.job_run ADD COLUMN IF NOT EXISTS worker_id uuid,
    ADD COLUMN IF NOT EXISTS lease_expires_at timestamptz,
    ADD COLUMN IF NOT EXISTS cancel_requested boolean DEFAULT false;
CREATE FUNCTION ca_studio.c1_pipeline_input_context(uuid,uuid,boolean) RETURNS jsonb
  LANGUAGE sql AS 'SELECT NULL::jsonb';
CREATE FUNCTION ca_studio.c1_native_stored_jobs(p_actor uuid,p_run uuid,p_epoch bigint,p_nonce uuid,p_signature text)
  RETURNS jsonb LANGUAGE sql AS 'SELECT NULL::jsonb';
INSERT INTO ca_studio.job_run(run_id,run_status) VALUES(gen_random_uuid(),'QUEUED');
""")
            windows=run([sys.executable,'scripts/migration-134-windows.py']).stdout
            blocked=run(psql,data=windows,check=False)
            if not blocked.returncode or b'Worker busy' not in blocked.stderr:
                raise RuntimeError('Release did not block active work: '+blocked.stderr.decode()[-600:])
            run(psql,data=b"UPDATE ca_studio.job_run SET run_status='SUCCEEDED' WHERE run_status='QUEUED';")
            run(psql,data=windows.removesuffix(b'COMMIT;\n')+b'ROLLBACK;\n')
            run(psql,data=b"DO $$ BEGIN IF to_regclass('ca_studio.dataset_refresh_config') IS NOT NULL OR to_regclass('ca_studio.oss_candidate_run') IS NOT NULL THEN RAISE EXCEPTION 'dry run committed'; END IF; END $$;")
            run(psql,data=windows)
            repeat=run(psql,data=windows).stdout
            if (b'Migrasi sudah terpasang' not in repeat or b'Migrasi kandidat OSS sudah terpasang' not in repeat
                    or b'Migrasi Menu Access sudah terpasang' not in repeat or b'Migrasi Create Group sudah terpasang' not in repeat):
                raise RuntimeError('Installer did not recognize the previous release')
            print('PASS: migrations 120–125 busy guard, rollback, commit and repeat on disposable PostgreSQL')
        with tempfile.TemporaryDirectory(prefix='.validation-isolated-',dir=ROOT) as folder:
            test=ROOT/'data-studio-worker/reader/tests/historical_isolated_worker.py'
            image='coreanalytics-windows-parquet-reader:candidate' if release else 'coreanalytics-131-reader:candidate'
            env=[]
            if candidates:
                if os.getenv('TEST_RELEASE_IMAGES')!='1':
                    image='coreanalytics-windows-parquet-reader:oss-candidates-local'
                env=['-e','STUDIO_PARQUET_STORAGE=oss','-e','STUDIO_OSS_CANDIDATES=1']
            for mode in (('loopback-oss',) if release else ('local','fake-oss')):
                root=Path(folder)/mode
                root.mkdir()
                result=run(['docker','run','--rm','--pull','never','--network','container:'+NAME,'--entrypoint','python',
                    *env,'-e','PYTHONPATH=/opt/reader:/tests','-e','TEST_STORAGE='+mode,
                    '-v',str(root)+':/work','-v',str(test.parent)+':/tests:ro',
                    image,'/tests/'+test.name])
                print(mode, result.stdout.decode().strip())
    finally:
        run(['docker','rm','-f',NAME],check=False)

if __name__=='__main__': main()
