import datetime
import json
import tempfile
import unittest
import uuid
from contextlib import contextmanager
from pathlib import Path
from unittest.mock import Mock, patch
import pyarrow as pa
import pyarrow.parquet as pq
from historical_audit_storage import LocalAuditStorage
from historical_validation_store import HistoricalStore
from historical_validation_worker import process_one
from historical_review_artifact import build_review_artifact
from parquet_reader import read_page


class Database:
    def __init__(self, job): self.job=job; self.calls=[]
    def __call__(self): return self
    def __enter__(self): return self
    def __exit__(self,*args): pass
    def execute(self,sql,params):
        self.calls.append((sql,params))
        if 'validation_claim' in sql: self.result={'success':True,'data':self.job}
        elif 'worker_complete' in sql: self.result=True
        elif 'worker_fail' in sql: self.result=True
        else: self.result=True
        return self
    def fetchone(self): return (self.result,)


class HistoricalStoreTests(unittest.TestCase):
    def setUp(self):
        self.tmp=tempfile.TemporaryDirectory();self.addCleanup(self.tmp.cleanup)
        self.root=Path(self.tmp.name); self.audit=self.root/'audits';self.audit.mkdir(mode=0o700)
        self.schema={'type':'struct','fields':[{'name':'id','type':'integer'},{'name':'day','type':'date'},{'name':'amount','type':'integer'}]}
    def snapshot(self, amount):
        run=str(uuid.uuid4()); directory=self.root/run/'output-0';directory.mkdir(parents=True)
        pq.write_table(pa.table({'id':pa.array([1],type=pa.int32()),'day':pa.array([datetime.date(2026,12,9)],type=pa.date32()),'amount':pa.array([amount],type=pa.int32())}),directory/'part-00000.parquet')
        (directory/'_SUCCESS').touch()
        (self.root/run/'manifest.json').write_text(json.dumps({'version':1,'run_id':run,'outputs':[{'id':'output','path':'output-0','row_count':1,'schema':self.schema}]}))
        return {'output_version_id':str(uuid.uuid4()),'run_id':run,'output_node_id':'output','row_count':1,'schema_json':self.schema}
    def job(self):
        return {'dataset_id':str(uuid.uuid4()),'generation':1,'active':self.snapshot(10),'candidate':self.snapshot(20),'keys':['id'],'date_column':'day','cutoff':'2026-12-10'}
    def test_comparison_sends_receipt_and_preserves_delta(self):
        job=self.job(); db=Database(job); store=HistoricalStore(db,self.root,LocalAuditStorage(self.audit))
        self.assertTrue(process_one(store))
        calls=[c for c in db.calls if 'worker_complete' in c[0]]
        self.assertEqual(len(calls),1)
        self.assertEqual(json.loads(calls[0][1][5]),{'added':0,'removed':0,'changed':1})
        files=list(self.audit.glob('*.parquet'));self.assertEqual(len(files),1)
        params=calls[0][1]
        self.assertEqual(params[11],1)
        visible=read_page(self.root,{'run_id':params[9],'node_id':'output','page':1})
        self.assertEqual(visible['rows'][0][2],'10')
        receipt={'audit_id':params[6],'sha256':params[7],'size_bytes':params[8]}
        page=store.audits.read_page(receipt)
        self.assertEqual(page['total'],1)
        self.assertEqual(page['items'][0]['changed_columns'],['amount'])
        self.assertEqual((page['items'][0]['old']['amount'],page['items'][0]['new']['amount']),(10,20))
        with files[0].open('ab') as out: out.write(b'tampered')
        with self.assertRaisesRegex(ValueError,'AUDIT_FILE_INVALID'): store.audits.read_page(receipt)
    def test_mismatched_snapshot_never_completes(self):
        job=self.job();job['candidate']['row_count']=2
        db=Database(job);self.assertTrue(process_one(HistoricalStore(db,self.root,LocalAuditStorage(self.audit))))
        self.assertFalse(any('worker_complete' in c[0] for c in db.calls))
        self.assertTrue(any('worker_fail' in c[0] for c in db.calls))
        self.assertEqual(list(self.audit.glob('*.parquet')),[])

    def test_zero_change_discards_unneeded_review_artifact(self):
        job=self.job()
        job['candidate']=self.snapshot(10)
        db=Database(job);store=HistoricalStore(db,self.root,LocalAuditStorage(self.audit))
        self.assertTrue(process_one(store))
        params=next(c[1] for c in db.calls if 'worker_complete' in c[0])
        self.assertEqual(json.loads(params[5]),{'added':0,'removed':0,'changed':0})
        self.assertFalse((self.root/params[9]).exists())

    def test_review_artifact_is_readable_by_native_parquet_reader(self):
        job=self.job()
        metadata=build_review_artifact(self.root/job['active']['run_id']/'output-0',self.root/job['candidate']['run_id']/'output-0',
            job['keys'],job['date_column'],job['cutoff'],self.root,self.schema,self.audit/'review.parquet')
        page=read_page(self.root,{'run_id':metadata['run_id'],'node_id':'output','page':1})
        self.assertEqual(page['total_rows'],1)
        self.assertEqual(page['rows'][0][2],'10')
        self.assertEqual(metadata['counts']['changed'],1)

    def test_remote_review_is_published_and_read_before_registration(self):
        job=self.job()
        storage=Mock()
        store=HistoricalStore(Database(job),self.root,LocalAuditStorage(self.audit),storage)
        @contextmanager
        def remote(root, remote_storage, run_id, node_id):
            self.assertIs(remote_storage,storage)
            storage.publish.assert_called_once()
            yield str(root)
        with patch('historical_validation_store.artifact_root',remote):
            review=store.build_review(job,self.root/job['active']['run_id']/'output-0',
                self.root/job['candidate']['run_id']/'output-0',self.audit/'remote.parquet')
        self.assertTrue(review['materialized'])
        self.assertEqual(storage.publish.call_args.args[1]['run_id'],review['run_id'])

    def test_failed_remote_publish_does_not_return_review(self):
        job=self.job()
        storage=Mock()
        storage.publish.side_effect=RuntimeError('upload failed')
        store=HistoricalStore(Database(job),self.root,LocalAuditStorage(self.audit),storage)
        before=set(self.root.iterdir())
        with self.assertRaisesRegex(RuntimeError,'upload failed'):
            store.build_review(job,self.root/job['active']['run_id']/'output-0',
                self.root/job['candidate']['run_id']/'output-0',self.audit/'failed.parquet')
        self.assertEqual(set(self.root.iterdir()),before)


if __name__=='__main__':unittest.main()
