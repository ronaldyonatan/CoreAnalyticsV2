"""Runs only against a synthetic throwaway PostgreSQL container."""
import datetime
import hashlib
import hmac
import json
import os
from pathlib import Path
import time
import uuid
from zoneinfo import ZoneInfo
import psycopg
import pyarrow as pa
import pyarrow.parquet as pq
from historical_audit_storage import LocalAuditStorage, OssAuditStorage
from oss_parquet_storage import OssStorage
from test_oss_storage import MemoryOSS, OperationError
from types import SimpleNamespace
from server import artifact_root
from historical_validation_main import check_privileges
from historical_validation_store import HistoricalStore
from historical_validation_worker import process_one
from parquet_reader import read_page

ROOT=Path('/work'); AUDIT=ROOT/'audit';AUDIT.mkdir(mode=0o700)
storage=None
isolated=os.getenv('STUDIO_OSS_CANDIDATES')=='1'
deleted=[]
if isolated:
    from oss_parquet_storage import finish_activation, manifest_digest, StorageError
    from unittest.mock import patch
if os.getenv('TEST_STORAGE')=='fake-oss':
    sdk=SimpleNamespace(PutObjectRequest=SimpleNamespace,GetObjectRequest=SimpleNamespace,DeleteObjectRequest=SimpleNamespace,
                        exceptions=SimpleNamespace(OperationError=OperationError))
    storage=OssStorage(sdk,MemoryOSS(),'fixture','fixture/parquet')
    objects=storage.client.objects
if os.getenv('TEST_STORAGE')=='loopback-oss':
    from oss_loopback import loopback_storage
    import atexit
    context_server=loopback_storage(delete_log=deleted if isolated else None)
    storage,objects=context_server.__enter__()
    atexit.register(context_server.__exit__,None,None,None)
audits=OssAuditStorage(AUDIT,storage) if storage else LocalAuditStorage(AUDIT)
def preview(snap):
    with artifact_root(ROOT,storage,snap['run_id'],'output') as path:
        return read_page(path,{'run_id':snap['run_id'],'node_id':'output','page':1})
USER=str(uuid.uuid4());DATASET=str(uuid.uuid4());GROUP=str(uuid.uuid4());MENU=str(uuid.uuid4())
SCHEMA={'type':'struct','fields':[{'name':'id','type':'integer'},{'name':'day','type':'date'},{'name':'amount','type':'integer'}]}
BASE=dict(host='127.0.0.1',port=5432,dbname='coreanalytics',password='fixture-password',connect_timeout=5)
def connect(role): return psycopg.connect(**BASE,user=role)
def control(action,*,verify=True,**fields):
    epoch=int(time.time());nonce=str(uuid.uuid4());payload=json.dumps({'action':action,**fields},separators=(',',':'))
    context=f'{USER}|DATASET|{DATASET}|{epoch}|{nonce}'
    signature=hmac.new(bytes.fromhex('12'*32),f'historical-validation-v1|{context}|{payload}'.encode(),hashlib.sha256).hexdigest()
    with connect('coreanalytics_app') as conn:
        result=conn.execute('SELECT ca_studio.historical_validation_control(%s,%s,%s,%s,%s,%s)',(USER,DATASET,epoch,nonce,payload,signature)).fetchone()[0]
        if isolated and verify and action=='DECIDE' and fields['approve'] and result['success']:
            finish_activation(conn,storage,fields['candidate_output_id'])
        return result
def snapshot(rows,*,fail=False):
    run=str(uuid.uuid4());out=ROOT/run/'output-0';out.mkdir(parents=True)
    pq.write_table(pa.table({'id':pa.array([r[0] for r in rows],type=pa.int32()),'day':pa.array([r[1] for r in rows],type=pa.date32()),'amount':pa.array([r[2] for r in rows],type=pa.int32())}),out/'part-00000.parquet')
    (out/'_SUCCESS').touch();(ROOT/run/'manifest.json').write_text(json.dumps({'version':1,'run_id':run,'outputs':[{'id':'output','path':'output-0','row_count':len(rows),'schema':SCHEMA}]}))
    target=storage
    if isolated:
        worker=uuid.uuid4()
        with connect('postgres') as conn:
            conn.execute("""INSERT INTO ca_studio.job_run(run_id,object_type,object_id,requested_by,
              run_status,pipeline_version,lease_generation,worker_id,lease_expires_at,cancel_requested)
              VALUES(%s,'DATASET',%s,%s,'RUNNING',1,1,%s,clock_timestamp()+interval '2 minutes',false)""",
              (run,DATASET,USER,worker))
        def stage(digest):
            with connect('coreanalytics_pipeline_worker') as conn:
                return conn.execute('SELECT ca_studio.oss_candidate_stage(%s,%s,1,%s)',(run,worker,digest)).fetchone()[0]
        if stage(None):
            try:
                with connect('coreanalytics_pipeline_worker') as conn:
                    conn.execute('SELECT ca_studio.oss_candidate_stage(%s,%s,2,NULL)',(run,worker))
                raise AssertionError('Stale lease accepted')
            except psycopg.errors.RaiseException as exc:
                assert 'PIPELINE_LEASE_LOST' in str(exc)
            target=storage.candidates()
    if target:
        target.publish(ROOT/run,json.loads((ROOT/run/'manifest.json').read_text()))
        if isolated and target is not storage:
            assert stage(manifest_digest(target.manifest(run)))
            assert storage.manifest(run) is None
    output=str(uuid.uuid4())
    with connect('postgres') as conn:
        if fail:
            conn.execute("UPDATE ca_studio.job_run SET run_status='FAILED',finished_at=clock_timestamp() WHERE run_id=%s",(run,))
            return None,run
        if isolated:
            conn.execute("UPDATE ca_studio.job_run SET run_status='SUCCEEDED',finished_at=clock_timestamp() WHERE run_id=%s",(run,))
        else:
            conn.execute("INSERT INTO ca_studio.job_run VALUES(%s,'DATASET',%s,%s,'SUCCEEDED',1,1,clock_timestamp())",(run,DATASET,USER))
        conn.execute("INSERT INTO ca_studio.pipeline_output VALUES(%s,%s,'output','fixture',%s,%s,%s::jsonb,false)",(output,run,run+'/output-0',len(rows),json.dumps(SCHEMA)))
    return output,run

with connect('postgres') as conn:
    conn.execute('INSERT INTO ca_identity.user_account VALUES(%s,true,false)',(USER,))
    conn.execute('INSERT INTO ca_identity.user_group VALUES(%s,true)',(GROUP,))
    conn.execute('INSERT INTO ca_identity.user_group_member VALUES(%s,%s)',(USER,GROUP))
    existing = conn.execute("SELECT menu_id FROM ca_identity.menu WHERE menu_code='DATA_STUDIO'").fetchone()
    if existing:
        MENU = existing[0]
    else:
        conn.execute("INSERT INTO ca_identity.menu VALUES(%s,'DATA_STUDIO',true)",(MENU,))
    conn.execute('INSERT INTO ca_identity.group_menu_access VALUES(%s,%s,true)',(GROUP,MENU))
    conn.execute("INSERT INTO ca_studio.object_catalog VALUES('DATASET',%s,'NATIVE_STORED_DATASET',1)",(DATASET,))
    conn.execute("INSERT INTO ca_studio.object_owner VALUES('DATASET',%s,%s)",(DATASET,USER))
    conn.execute("INSERT INTO ca_studio.object_document VALUES('DATASET',%s,1,'{\"source\":\"POSTGRES_NATIVE\"}')",(DATASET,))
today=datetime.datetime.now(ZoneInfo('Asia/Jakarta')).date();past=today-datetime.timedelta(days=1)
old,old_run=snapshot([(1,past,10),(2,today,20)])
store=HistoricalStore(lambda: connect('coreanalytics_pipeline_worker'),ROOT,audits,storage)
with connect('coreanalytics_pipeline_worker') as conn: check_privileges(conn)
store.ping()
setup=control('PREPARE',keys=['id'],date_column='day',grace_days=0,reviewer_user_id=USER)
assert setup['success'] and process_one(store)
state=control('VIEW')['data'];assert state['state']=='ready' and state['active_output_id']==old
candidate,candidate_run=snapshot([(1,past,11),(2,today,21),(3,today,33)])
assert process_one(store)
state=control('VIEW')['data'];assert state['state']=='pending' and state['candidate_output_id']==candidate
with connect('postgres') as conn:
    snap=conn.execute('SELECT ca_studio.c1_native_stored_snapshot(%s)',(DATASET,)).fetchone()[0]
page=preview(snap)
assert {int(row[0]):int(row[2]) for row in page['rows']}=={1:10,2:21,3:33}
event=next(e for e in state['events'] if e.get('audit_id'))
receipt=control('AUDIT',audit_id=event['audit_id'])['data']
delta=audits.read_page(receipt)['items'][0]
assert delta['old']['amount']==10 and delta['new']['amount']==11
epoch=int(time.time());nonce=str(uuid.uuid4())
def sign(message): return hmac.new(bytes.fromhex('12'*32),message.encode(),hashlib.sha256).hexdigest()
with connect('coreanalytics_app') as conn:
    overview=conn.execute('SELECT ca_studio.data_forensics_overview(%s,%s,%s,%s)',(USER,epoch,nonce,sign(f'data-forensics-overview-v1|{USER}|{epoch}|{nonce}'))).fetchone()[0]
    assert overview['data']['datasets'][0]['state']=='pending'
    for op,total in [('MARK',1),('LIST',1),('UNMARK',0)]:
        nonce=str(uuid.uuid4())
        signature=sign(f"forensics-row-review-v1|{USER}|DATASET|{DATASET}|{epoch}|{nonce}|{event['audit_id']}|{op}|0")
        marked=conn.execute('SELECT ca_studio.historical_row_review_control(%s,%s,%s,%s,%s,%s,%s,%s)',(USER,DATASET,event['audit_id'],epoch,nonce,op,0,signature)).fetchone()[0]
        assert marked['data']['total']==total
stale_generation=state['generation']
newer,newer_run=snapshot([(1,past,12),(2,today,25),(3,today,33),(4,today,44)])
assert not control('DECIDE',candidate_output_id=candidate,generation=stale_generation,approve=True)['success']
assert process_one(store)
state=control('VIEW')['data'];assert state['state']=='pending' and state['candidate_output_id']==newer
with connect('postgres') as conn:
    snap=conn.execute('SELECT ca_studio.c1_native_stored_snapshot(%s)',(DATASET,)).fetchone()[0]
page=preview(snap)
assert {int(row[0]):int(row[2]) for row in page['rows']}=={1:10,2:25,3:33,4:44}
event=next(e for e in state['events'] if e.get('audit_id'))
latest=audits.read_page(control('AUDIT',audit_id=event['audit_id'])['data'])['items'][0]
assert latest['old']['amount']==10 and latest['new']['amount']==12
with connect('postgres') as conn:
    conn.execute("UPDATE ca_studio.historical_validation_retired_candidate SET not_before=clock_timestamp()-interval '1 second' WHERE output_version_id=%s",(candidate,))
assert store.retire_one()
if storage:
    assert not any('/'+candidate_run+'/' in k and k.endswith('.parquet') for k in objects)
else:
    assert not (ROOT/candidate_run/'output-0').exists()
assert audits.read_page(receipt)['items'][0]['new']['amount']==11
if isolated:
    assert not store.retire_one()
    assert storage.manifest(newer_run) is None and storage.candidates().manifest(newer_run)
    decision=dict(candidate_output_id=newer,generation=state['generation'],approve=True)
    try:
        control('DECIDE',verify=False,**decision)
        raise AssertionError('Commit without verified promotion')
    except psycopg.errors.RaiseException as exc:
        assert 'OSS_CANDIDATE_UNVERIFIED' in str(exc)
    with patch.object(storage,'_put',side_effect=OSError('copy failed')):
        try:
            control('DECIDE',**decision)
            raise AssertionError('Commit despite copy failure')
        except OSError:
            pass
    assert control('VIEW')['data']['state']=='pending'
    assert storage.manifest(newer_run) is None and preview(snap)==page
assert control('DECIDE',candidate_output_id=newer,generation=state['generation'],approve=True)['success']
assert control('VIEW')['data']['active_output_id']==newer
if isolated:
    with patch.object(storage,'retire_dataset_output',side_effect=StorageError('retry')):
        try:
            store.retire_one()
            raise AssertionError('cleanup failure ignored')
        except StorageError:
            pass
    assert store.retire_one() and not store.retire_one()
    assert storage.candidates().manifest(newer_run) is None
    assert preview({'run_id':newer_run})['rows'][0][2]=='12'
    auto,auto_run=snapshot([(1,past,12),(2,today,26),(3,today,33),(4,today,44)])
    assert process_one(store) and control('VIEW')['data']['active_output_id']==auto
    assert store.retire_one() and preview({'run_id':auto_run})['rows'][1][2]=='26'
    rejected,rejected_run=snapshot([(1,past,99),(2,today,27),(3,today,33),(4,today,44)])
    assert process_one(store)
    pending=control('VIEW')['data']
    assert control('DECIDE',candidate_output_id=rejected,generation=pending['generation'],approve=False)['success']
    assert store.retire_one() and storage.manifest(rejected_run) is None
    _,failed_run=snapshot([(1,past,12)],fail=True)
    assert storage.candidates().manifest(failed_run) and store.retire_one()
    assert storage.manifest(failed_run) is None
    assert preview({'run_id':old_run})['rows'][0][2]=='10'
    assert audits.read_page(receipt)['items'][0]['new']['amount']==11
    assert deleted and all('/_candidates/' in key for key in deleted)
    assert not any('/_candidates/' in key for key in objects)
    print('PASS: scoped delete, failed promotion rollback, retries, automatic approval, rejection and legacy reads')
with connect('postgres') as conn:
    conn.execute("INSERT INTO ca_studio.historical_validation_event(dataset_id,generation,candidate_output_id,action) SELECT %s,999,%s,'CHECKING' FROM generate_series(1,55)",(DATASET,newer))
def history(before=0,actor=USER,invalid=False):
    epoch=int(time.time());nonce=str(uuid.uuid4());context=f'{actor}|DATASET|{DATASET}|{epoch}|{nonce}'
    signature=hmac.new(bytes.fromhex('12'*32),f'historical-history-v1|{context}|{before}'.encode(),hashlib.sha256).hexdigest()
    with connect('coreanalytics_app') as conn:
        return conn.execute('SELECT ca_studio.historical_validation_history(%s,%s,%s,%s,%s,%s)',(actor,DATASET,epoch,nonce,before,'0'*64 if invalid else signature)).fetchone()[0]
first=history();assert first['success'] and len(first['data']['items'])==50 and first['data']['next_before']
second=history(first['data']['next_before']);assert second['success'] and second['data']['items'] and second['data']['items'][0]['event_id'] < first['data']['items'][-1]['event_id']
assert not history(invalid=True)['success'] and not history(actor=str(uuid.uuid4()))['success']
print('PASS: real worker, setup, refresh, audit, retention, PIC approval and authorized paginated history')
