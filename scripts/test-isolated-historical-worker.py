"""Run the real worker against a disposable, synthetic PostgreSQL instance."""
import os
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
        migration=(ROOT/'voice-auth-backend/migrations/115_local_historical_validation_gate.sql').read_text()
        history_migration=(ROOT/'voice-auth-backend/migrations/116_local_historical_forensics_history.sql').read_text()
        grants='''
GRANT EXECUTE ON FUNCTION ca_studio.historical_validation_control(uuid,uuid,bigint,uuid,text,text) TO coreanalytics_app;
GRANT EXECUTE ON FUNCTION ca_studio.historical_validation_worker_ping(uuid),
 ca_studio.historical_validation_claim(uuid,integer),ca_studio.historical_validation_setup_heartbeat(uuid,bigint,uuid,integer),
 ca_studio.historical_validation_setup_finish(uuid,bigint,uuid,boolean),ca_studio.historical_validation_heartbeat(uuid,uuid,bigint,uuid,integer),
 ca_studio.historical_validation_worker_fail(uuid,uuid,bigint,uuid),ca_studio.historical_validation_retire_claim(uuid),
 ca_studio.historical_validation_retire_finish(uuid,uuid),
 ca_studio.historical_validation_worker_complete(uuid,uuid,uuid,bigint,uuid,jsonb,uuid,text,bigint,uuid,uuid,bigint) TO coreanalytics_pipeline_worker;
'''
        run(['docker','exec','-i',NAME,'psql','-q','-X','-U','postgres','-d','coreanalytics','-v','ON_ERROR_STOP=1'],data=(schema+'\n'+migration+'\n'+history_migration+'\n'+grants).encode())
        with tempfile.TemporaryDirectory(prefix='.validation-isolated-',dir=ROOT) as folder:
            test=ROOT/'data-studio-worker/reader/tests/historical_isolated_worker.py'
            result=run(['docker','run','--rm','--network','container:'+NAME,'--entrypoint','python',
                '-e','PYTHONPATH=/opt/reader','-v',folder+':/work','-v',str(test)+':/test.py:ro','coreanalytics-historical-reader:local','/test.py'])
            print(result.stdout.decode().strip())
    finally:
        run(['docker','rm','-f',NAME],check=False)

if __name__=='__main__': main()
