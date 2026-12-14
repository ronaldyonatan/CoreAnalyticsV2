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
        with tempfile.TemporaryDirectory(prefix='.validation-isolated-',dir=ROOT) as folder:
            test=ROOT/'data-studio-worker/reader/tests/historical_isolated_worker.py'
            for mode in ('local','fake-oss'):
                root=Path(folder)/mode
                root.mkdir()
                result=run(['docker','run','--rm','--pull','never','--network','container:'+NAME,'--entrypoint','python',
                    '-e','PYTHONPATH=/opt/reader:/tests','-e','TEST_STORAGE='+mode,
                    '-v',str(root)+':/work','-v',str(test.parent)+':/tests:ro',
                    'coreanalytics-131-reader:candidate','/tests/'+test.name])
                print(mode, result.stdout.decode().strip())
    finally:
        run(['docker','rm','-f',NAME],check=False)

if __name__=='__main__': main()
