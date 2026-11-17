import hashlib
import json
import os
import sys
import tempfile
import unittest
import uuid
from pathlib import Path
from unittest.mock import patch
sys.path.insert(0,str(Path(__file__).resolve().parents[1]))
sys.path.insert(0,str(Path(__file__).resolve().parents[2]))
from pyspark.sql import SparkSession
from run_batch import run
from integration_runtime.typesense import TypesenseDestination

class FileDestinationExecutionTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.spark=SparkSession.builder.master('local[1]').appName('Integration runtime test').config('spark.ui.enabled','false').config('spark.sql.shuffle.partitions','1').getOrCreate()
        cls.spark.sparkContext.setLogLevel('ERROR')
    @classmethod
    def tearDownClass(cls):cls.spark.stop()
    def setUp(self):
        self.temp=tempfile.TemporaryDirectory();self.addCleanup(self.temp.cleanup);self.root=Path(self.temp.name)
        self.source=self.root/'uploads';self.source.mkdir();self.path=self.source/'content';self.path.write_text('id,name,amount\n001,Ana,10\n002,Bob,20\n')
        env=patch.dict(os.environ,{'STUDIO_BATCH_STORAGE_ROOT':str(self.root/'outputs'),'STUDIO_FILE_SOURCE_ROOT':str(self.source),'STUDIO_TYPESENSE_ALLOWED_NETWORKS':'8.8.8.8/32'})
        env.start();self.addCleanup(env.stop)
        self.config={'kind':'typesense','connection_id':str(uuid.uuid4()),'collection':'people','mode':'upsert','id_column':'id','mapping':{'name':'name','amount':'amount'},'batch_size':1,'alias':None,
                     'config':{'host':'search.example','port':443},'api_key':'test-secret','schema':{'name':'people','fields':[{'name':'name','type':'string'},{'name':'amount','type':'int64'}]}}
    def request(self):
        return {'run_id':str(uuid.uuid4()),'sources':[{'id':'file','kind':'file','path':str(self.path),'format':'csv','options':{},
          'columns':[{'name':'id','type':'string'},{'name':'name','type':'string'},{'name':'amount','type':'integer'}],
          'sha256':hashlib.sha256(self.path.read_bytes()).hexdigest()}],
          'nodes':[],'outputs':[{'id':'out','name':'People','input':{'node':'file','port':'main'},'destination':self.config}]}
    def test_full_file_to_typesense_has_no_permanent_analytical_output(self):
        documents=[]
        def transport(method,path,body,content):
            self.assertIn('/documents/import?',path)
            batch=[json.loads(line) for line in body.splitlines()];documents.extend(batch)
            return 200,b'\n'.join(b'{"success":true}' for _ in batch)
        client=TypesenseDestination(self.config['config'],'secret','8.8.8.8/32',transport=transport)
        request=self.request()
        with patch('integration_runtime.typesense.TypesenseDestination',return_value=client):result=run(request,self.spark)
        self.assertEqual([item['id'] for item in documents],['001','002'])
        self.assertEqual(result['outputs'][0]['metrics']['records_written'],2)
        self.assertEqual([p.name for p in (self.root/'outputs'/request['run_id']).iterdir()],['manifest.json'])
        self.assertFalse(any(path.name.startswith('.inputs-') for path in (self.root/'outputs').iterdir()))
    def test_partial_import_failure_is_retained_in_receipt(self):
        client=TypesenseDestination(self.config['config'],'secret','8.8.8.8/32',transport=lambda *args:(200,b'{"success":false,"code":400,"error":"sensitive data"}'),sleep=lambda _:None)
        with patch('integration_runtime.typesense.TypesenseDestination',return_value=client):result=run(self.request(),self.spark)
        self.assertEqual(result['outputs'][0]['metrics']['records_rejected'],2)
        self.assertNotIn('sensitive',json.dumps(result))
    def test_legacy_file_to_parquet_preserves_typed_values(self):
        request=self.request();del request['outputs'][0]['destination'];result=run(request,self.spark)
        frame=self.spark.read.parquet(str(self.root/'outputs'/request['run_id']/result['outputs'][0]['path']))
        self.assertEqual(frame.count(),2);self.assertEqual(frame.first()['id'],'001');self.assertEqual(frame.first()['amount'],10)
    def test_full_refresh_switches_alias_only_after_all_documents(self):
        self.config.update(mode='full_refresh',alias='people_live');calls=[]
        def transport(method,path,body,content):
            calls.append((method,path))
            if '/documents/import?' in path:return 200,b'{"success":true}'
            return 200,b'{}'
        client=TypesenseDestination(self.config['config'],'secret','8.8.8.8/32',transport=transport)
        with patch('integration_runtime.typesense.TypesenseDestination',return_value=client):result=run(self.request(),self.spark)
        self.assertEqual(calls[0],('POST','/collections'));self.assertEqual(calls[-1],('PUT','/aliases/people_live'))
        self.assertEqual(result['outputs'][0]['metrics']['records_written'],2)
    def test_uncertain_writes_are_recorded_without_blind_replay(self):
        from integration_runtime.typesense import TypesenseError
        calls=[]
        def transport(*args):calls.append(1);raise TypesenseError('TYPESENSE_TRANSPORT_UNCERTAIN')
        client=TypesenseDestination(self.config['config'],'secret','8.8.8.8/32',transport=transport)
        with patch('integration_runtime.typesense.TypesenseDestination',return_value=client):result=run(self.request(),self.spark)
        self.assertEqual(len(calls),1);self.assertEqual(result['outputs'][0]['metrics']['records_uncertain'],1)
    def test_duplicate_document_ids_are_rejected_before_external_writes(self):
        self.path.write_text('id,name,amount\n001,Ana,10\n001,Bob,20\n')
        calls=[]
        client=TypesenseDestination(self.config['config'],'secret','8.8.8.8/32',transport=lambda *args:calls.append(args))
        with patch('integration_runtime.typesense.TypesenseDestination',return_value=client):
            with self.assertRaisesRegex(ValueError,'DESTINATION_DUPLICATE_ID'):run(self.request(),self.spark)
        self.assertEqual(calls,[])
