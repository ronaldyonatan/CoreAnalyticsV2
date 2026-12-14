import io
import datetime
import tempfile
import unittest
import uuid
from pathlib import Path
from types import SimpleNamespace

import pyarrow as pa
import pyarrow.parquet as pq

from oss_parquet_storage import OssStorage, StorageError
from server import create_app
from historical_audit_storage import LocalAuditStorage, OssAuditStorage
from historical_validation_store import HistoricalStore


class OperationError(Exception):
    def unwrap(self):
        return SimpleNamespace(code=self.args[0])


class MemoryOSS:
    def __init__(self):
        self.objects = {}
        self.fail_part = False

    def put_object(self, request):
        if self.fail_part and request.key.endswith('.parquet'):
            raise OperationError('AccessDenied')
        if request.forbid_overwrite and request.key in self.objects:
            raise OperationError('ObjectAlreadyExists')
        data = request.body if isinstance(request.body, bytes) else request.body.read()
        assert len(data) == request.content_length
        self.objects[request.key] = data

    def get_object(self, request):
        if request.key not in self.objects:
            raise OperationError('NoSuchKey')
        stream = io.BytesIO(self.objects[request.key])
        stream.iter_bytes = lambda: iter(lambda: stream.read(16384), b'')
        return SimpleNamespace(body=stream)

    def delete_object(self, request):
        self.objects.pop(request.key, None)


class OssStorageTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        output = self.root / 'output-0'
        output.mkdir()
        pq.write_table(pa.table({'name': ['a', 'b']}), output / 'part-00000.parquet')
        self.run_id = str(uuid.uuid4())
        schema = {'type': 'struct', 'fields': [{'name': 'name', 'type': 'string'}]}
        self.manifest = {'version': 1, 'run_id': self.run_id, 'outputs': [
            {'id': 'output', 'path': 'output-0', 'schema': schema, 'row_count': 2},
        ]}
        self.client = MemoryOSS()
        sdk = SimpleNamespace(PutObjectRequest=SimpleNamespace, GetObjectRequest=SimpleNamespace, DeleteObjectRequest=SimpleNamespace,
                              exceptions=SimpleNamespace(OperationError=OperationError))
        self.storage = OssStorage(sdk, self.client, 'test-bucket', 'coreanalytics/parquet')

    def test_publication_and_authenticated_preview(self):
        self.assertIsNone(self.storage.manifest(self.run_id))
        self.storage.publish(self.root, self.manifest)
        committed = self.storage.manifest(self.run_id)
        self.assertTrue(next(reversed(self.client.objects)).endswith('/manifest.json'))
        with self.assertRaises(StorageError):
            self.storage.publish(self.root, self.manifest)
        self.assertEqual(self.storage.manifest(self.run_id), committed)

        token = 'a' * 32
        with create_app('/nonexistent', token, self.storage).test_client() as client:
            response = client.post('/internal/output-page', headers={'X-Studio-Reader-Token': token},
                                   json={'run_id': self.run_id, 'node_id': 'output', 'page': 1})
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json['data']['rows'], [['a'], ['b']])

    def test_historical_review_is_published_as_readable_oss_output(self):
        audit = self.root / 'audit'
        audit.mkdir(mode=0o700)
        old, new = self.root / 'old', self.root / 'new'
        old.mkdir(); new.mkdir()
        for directory, amount in ((old, 10), (new, 20)):
            pq.write_table(pa.table({'id': pa.array([1],type=pa.int32()),
                'day': pa.array([datetime.date(2026,12,9)],type=pa.date32()),
                'amount': pa.array([amount],type=pa.int32())}),directory/'part-00000.parquet')
            (directory/'_SUCCESS').touch()
        schema={'type':'struct','fields':[{'name':'id','type':'integer'},
            {'name':'day','type':'date'},{'name':'amount','type':'integer'}]}
        job={'candidate':{'schema_json':schema},'keys':['id'],
             'date_column':'day','cutoff':'2026-12-10'}
        store=HistoricalStore(None,self.root,LocalAuditStorage(audit),self.storage)
        review=store.build_review(job,old,new,audit/'review.parquet')
        with create_app('/nonexistent','a'*32,self.storage).test_client() as client:
            response=client.post('/internal/output-page',headers={'X-Studio-Reader-Token':'a'*32},
                json={'run_id':review['run_id'],'node_id':'output','page':1})
        self.assertEqual(response.status_code,200)
        self.assertEqual(response.json['data']['rows'][0][2],'10')

    def test_forensic_audit_round_trip_and_integrity(self):
        audit = self.root / 'audit'
        audit.mkdir(mode=0o700)
        audits = OssAuditStorage(audit,self.storage)
        with audits.stage() as staged:
            pq.write_table(pa.table({'kind':['changed'],
                'previous':[{'amount':10}], 'candidate':[{'amount':20}]}),staged.path)
            Path(staged.path).chmod(0o600)
            receipt=staged.receipt()
            staged.commit_started=True
            staged.attached=True
        self.assertEqual(list(audit.iterdir()),[])
        page=audits.read_page(receipt)
        self.assertEqual(page['items'][0]['changed_columns'],['amount'])
        self.assertEqual(page['items'][0]['new']['amount'],20)
        key=next(key for key in self.client.objects if key.endswith('/audit.parquet'))
        self.client.objects[key]=self.client.objects[key][:-1]+b'x'
        with self.assertRaisesRegex(ValueError,'INTEGRITY_FAILED'):
            audits.read_page(receipt)

    def test_failed_upload_has_no_visible_manifest(self):
        self.client.fail_part = True
        with self.assertRaises(StorageError):
            self.storage.publish(self.root, self.manifest)
        self.assertIsNone(self.storage.manifest(self.run_id))

    def test_retirement_is_idempotent_and_keeps_other_outputs(self):
        other=self.root/'output-1'
        other.mkdir()
        pq.write_table(pa.table({'name':['other']}),other/'part-00000.parquet')
        self.manifest['outputs'].append({'id':'other','path':'output-1',
                                         'schema':self.manifest['outputs'][0]['schema'],'row_count':1})
        self.storage.publish(self.root,self.manifest)
        self.storage.retire_dataset_output(self.run_id)
        self.storage.retire_dataset_output(self.run_id)
        keys=self.client.objects
        self.assertFalse(any('/output-0/' in key for key in keys))
        self.assertTrue(any('/output-1/' in key for key in keys))
        self.assertIsNotNone(self.storage.manifest(self.run_id))

    def test_chart_reads_remote_parquet(self):
        self.storage.publish(self.root, self.manifest)
        token = 'a' * 32
        with create_app('/nonexistent', token, self.storage).test_client() as client:
            response = client.post('/internal/output-aggregate', headers={'X-Studio-Reader-Token': token},
                                   json={'run_id': self.run_id, 'node_id': 'output',
                                         'spec': {'dimension': 'name', 'aggregation': 'count',
                                                  'chart_type': 'column', 'limit': 10,
                                                  'sort': 'dimension_asc'}})
        self.assertEqual(response.status_code, 200)
        self.assertEqual([row['value'] for row in response.json['data']['rows']], [1, 1])
