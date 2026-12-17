"""Exercise synthetic Parquet and live local SQL in rollback-only transactions."""
import json
import os
import sys
from pathlib import Path
import subprocess
import tempfile
import uuid

ROOT=Path(__file__).resolve().parents[1]
DOCKER=['docker','--context','desktop-linux']
PSQL=DOCKER+['exec','-i','postgres-db','sh','-c','PGPASSWORD="$POSTGRES_PASSWORD" psql -qXAt -U "$POSTGRES_USER" -d coreanalytics -v ON_ERROR_STOP=1']
DATASET=uuid.UUID(os.environ.get('LOCAL_FORENSICS_TEST_DATASET','f2ac5dc9-967b-4b2d-952e-ff4d272ff0c5'))

def run(args, *, data=None):
    result=subprocess.run(args,cwd=ROOT,input=data,stdout=subprocess.PIPE,stderr=subprocess.PIPE,timeout=180)
    if result.returncode:
        raise RuntimeError('LOCAL_INTEGRATION_FAILED: '+result.stderr.decode(errors='replace')[-1800:])
    return result.stdout.decode()

def test_contention(setup):
    """Hold the same dataset lock as a concurrent submitter in a second session."""
    with subprocess.Popen(PSQL,cwd=ROOT,stdin=subprocess.PIPE,stdout=subprocess.PIPE,text=True) as other:
        try:
            other.stdin.write(f"""BEGIN;
                SET LOCAL idle_in_transaction_session_timeout='20s';
                SELECT 'locked' FROM ca_studio.object_owner
                  WHERE object_type='DATASET' AND object_id='{DATASET}' FOR UPDATE NOWAIT;
            """)
            other.stdin.flush()
            if other.stdout.readline().strip()!='locked':
                raise RuntimeError('FIXTURE_LOCK_UNAVAILABLE')
            run(PSQL,data=(setup+"""
              DO $$
              BEGIN
                IF ca_studio.forensic_enqueue(current_setting('test.validation_dataset')::uuid,
                     current_setting('test.validation_reviewer')::uuid,'weekly',clock_timestamp(),true) IS NOT NULL
                   THEN RAISE EXCEPTION 'contending submitter queued a job'; END IF;
              END $$;
              ROLLBACK;
            """).encode())
        finally:
            other.communicate('ROLLBACK;\n',timeout=25)
        if other.returncode:
            raise RuntimeError('FIXTURE_LOCK_SESSION_FAILED')


def main():
    if (ROOT/'.env.native-mode').read_text().strip()!='STUDIO_COMPOSE_TARGET=1' or run(['docker','context','show']).strip()!='desktop-linux':
        raise RuntimeError('LOCAL_DOCKER_REQUIRED')
    source='''
import datetime,json,uuid
from pathlib import Path
from zoneinfo import ZoneInfo
import pyarrow as pa, pyarrow.parquet as pq
import os
from contextlib import ExitStack
from historical_audit_storage import OssAuditStorage
from server import artifact_root
from historical_review_artifact import build_review_artifact
from historical_audit_storage import LocalAuditStorage
from parquet_reader import read_page
root=Path('/work');audits=root/'audit';audits.mkdir(mode=0o700)
stack=ExitStack()
storage=None
if os.getenv('TEST_STORAGE')=='loopback-oss':
 from oss_loopback import loopback_storage
 storage,objects=stack.enter_context(loopback_storage())
audit_store=OssAuditStorage(audits,storage) if storage else LocalAuditStorage(audits)
def publish(run):
 if storage:
  storage.publish(root/run,json.loads((root/run/'manifest.json').read_text()))
 path=stack.enter_context(artifact_root(root,storage,run,'output'))
 return Path(path)
today=datetime.datetime.now(ZoneInfo('Asia/Jakarta')).date(); past=today-datetime.timedelta(days=1)
schema={'type':'struct','fields':[{'name':'id','type':'integer'},{'name':'day','type':'date'},{'name':'amount','type':'integer'}]}
def snapshot(rows):
 run=str(uuid.uuid4());out=root/run/'output-0';out.mkdir(parents=True)
 pq.write_table(pa.table({'id':pa.array([r[0] for r in rows],type=pa.int32()),'day':pa.array([r[1] for r in rows],type=pa.date32()),'amount':pa.array([r[2] for r in rows],type=pa.int32())}),out/'part-00000.parquet')
 (out/'_SUCCESS').touch();(root/run/'manifest.json').write_text(json.dumps({'version':1,'run_id':run,'outputs':[{'id':'output','path':'output-0','row_count':len(rows),'schema':schema}]}));return run
old=snapshot([(1,past,10),(2,today,20)]);new=snapshot([(1,past,11),(2,today,21),(3,today,33)])
with audit_store.stage() as audit:
 review=build_review_artifact(publish(old)/old/'output-0',publish(new)/new/'output-0',['id'],'day',today.isoformat(),root,schema,audit.path)
 receipt=audit.receipt();audit.attached=True
 safe=publish(review['run_id'])
 page=read_page(safe,{'run_id':review['run_id'],'node_id':'output','page':1})
 rows={int(r[0]):int(r[2]) for r in page['rows']}
 assert rows=={1:10,2:21,3:33} and review['counts']=={'added':0,'removed':0,'changed':1}
 assert audit_store.read_page(receipt)['items'][0]['changed_columns']==['amount']
 newer=snapshot([(1,past,12),(2,today,25),(3,today,33),(4,today,44)])
 with audit_store.stage() as second_audit:
  second=build_review_artifact(safe/review['run_id']/'output-0',publish(newer)/newer/'output-0',['id'],'day',today.isoformat(),root,schema,second_audit.path)
  second_receipt=second_audit.receipt();second_audit.attached=True
  page2=read_page(publish(second['run_id']),{'run_id':second['run_id'],'node_id':'output','page':1})
  assert {int(r[0]):int(r[2]) for r in page2['rows']}=={1:10,2:25,3:33,4:44}
  delta=audit_store.read_page(second_receipt)['items'][0]
  assert delta['old']['amount']==10 and delta['new']['amount']==12
 print(json.dumps({'old_run':old,'new_run':new,'old_id':str(uuid.uuid4()),'new_id':str(uuid.uuid4()),'worker':str(uuid.uuid4()),
  'review_id':str(uuid.uuid4()),'review_run':review['run_id'],'review_rows':review['row_count'],'counts':review['counts'],
  'audit_id':receipt['audit_id'],'audit_sha':receipt['sha256'],'audit_size':receipt['size_bytes'],'schema':schema,
  'newer_run':newer,'newer_id':str(uuid.uuid4()),'second_review_id':str(uuid.uuid4()),'second_review_run':second['run_id'],
  'second_review_rows':second['row_count'],'second_counts':second['counts'],'second_audit_id':second_receipt['audit_id'],
  'second_audit_sha':second_receipt['sha256'],'second_audit_size':second_receipt['size_bytes']}))
stack.close()
'''
    with tempfile.TemporaryDirectory(prefix='.validation-integration-',dir=ROOT) as temp:
        oss=os.getenv('TEST_STORAGE')=='loopback-oss'
        image='coreanalytics-windows-parquet-reader:candidate' if oss else 'coreanalytics-historical-reader:local'
        flags=['-e','TEST_STORAGE=loopback-oss','-e','PYTHONPATH=/tests','-v',str(ROOT/'data-studio-worker/reader/tests')+':/tests:ro'] if oss else []
        fixture=json.loads(run(DOCKER+['run','--rm','--network','none','--entrypoint','python',
            '-v',temp+':/work',*flags,image,'-c',source]))
        owner=run(PSQL,data=f"SELECT owner_user_id FROM ca_studio.object_owner WHERE object_type='DATASET' AND object_id='{DATASET}';".encode()).strip()
        if not owner:
            raise RuntimeError('Choose a local STORED query dataset with LOCAL_FORENSICS_TEST_DATASET')
        fixture.update(validation_dataset=DATASET,validation_reviewer=uuid.UUID(owner))
        settings=[]
        for key,value in fixture.items():
            raw=json.dumps(value,separators=(',',':')) if isinstance(value,(dict,list)) else str(value)
            settings.append("SELECT set_config('test."+key+"','"+raw.replace("'","''")+"',true);")
        migration=(ROOT/'voice-auth-backend/migrations/115_local_historical_validation_gate.sql').read_text()
        smoke=(ROOT/'data-studio-worker/reader/tests/historical_integration_smoke.sql').read_text()
        windows=(ROOT/'voice-auth-backend/migrations/121_local_forensic_windows.sql').read_text()
        windows+='\n'+(ROOT/'voice-auth-backend/migrations/122_local_dataset_refresh.sql').read_text()
        if oss:
            windows=run([sys.executable,'scripts/migration-134-windows.py','--body'])*2
        window_test=(ROOT/'data-studio-worker/reader/tests/historical_window_smoke.sql').read_text()
        setup=("BEGIN;\nSET LOCAL lock_timeout='3s';\n"
             "SELECT to_regclass('ca_studio.historical_validation_policy') IS NULL AS install_gate \\gset\n"
             "\\if :install_gate\n"+migration+"\n\\endif\n"+
             '\n'.join(settings)+'\n'+windows+'\n'+
             "DELETE FROM ca_studio.dataset_refresh_config WHERE dataset_id=current_setting('test.validation_dataset')::uuid;\n"+smoke+'\n')
        test_contention(setup)
        if os.getenv('LOCAL_TEST_DATASET_REFRESH') == '1':
            window_test=(ROOT/'data-studio-worker/reader/tests/dataset_refresh_smoke.sql').read_text()+'\n'+window_test
        run(PSQL,data=(setup+window_test+'\nROLLBACK;\n').encode())
    print('PASS: Parquet, audit, ETL binding, approval, two sessions, schedule, leases and atomic publication. Database rolled back.')

if __name__=='__main__': main()
