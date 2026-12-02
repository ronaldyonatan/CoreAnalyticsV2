import io
import tempfile
import unittest
import uuid
from pathlib import Path
from types import SimpleNamespace

import pyarrow as pa
import pyarrow.parquet as pq

from oss_parquet_storage import OssStorage, StorageError
from server import create_app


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
        sdk = SimpleNamespace(PutObjectRequest=SimpleNamespace, GetObjectRequest=SimpleNamespace,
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

    def test_failed_upload_has_no_visible_manifest(self):
        self.client.fail_part = True
        with self.assertRaises(StorageError):
            self.storage.publish(self.root, self.manifest)
        self.assertIsNone(self.storage.manifest(self.run_id))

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
