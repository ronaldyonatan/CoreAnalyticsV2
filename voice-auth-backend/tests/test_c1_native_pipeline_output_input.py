"""Stage 2 regression tests; no database or external network writes."""
import copy
import json
import uuid
import unittest
from unittest.mock import Mock
from app.services.studio_batch_bindings import bind_native_parquet_source
from app.services.studio_native_pipeline_dispatcher import bind_leased_direct_inputs, bind_native_direct_inputs

class NativePipelineOutputInputTests(unittest.TestCase):
    def setUp(self):
        self.run,self.upstream,self.output,self.worker=(str(uuid.uuid4()) for _ in range(4))
        self.source={'id':'input','kind':'dataset','dataset_id':self.output}
        self.graph={'sources':[self.source],'nodes':[],'outputs':[{'id':'output','name':'Trial','input':{'node':'input','port':'out'}}]}
        self.schema={'type':'struct','fields':[{'name':'ID','type':'long','nullable':True,'metadata':{}}]}
        self.meta={'object_status':'NATIVE_PIPELINE_OUTPUT','access_mode':'PARQUET','source_kind':'PARQUET',
            'row_policy_enabled':False,'restriction':{'protected':False},'dataset_version':2,
            'storage_path':self.upstream+'/output-2','snapshot':{'run_id':self.upstream,'output_version_id':self.output,
            'output_node_id':'out-second','row_count':37,'schema_json':json.dumps(self.schema)}}
    def test_binding_exact_version(self):
        result=bind_native_parquet_source(self.source,self.meta)
        self.assertEqual(result,{'id':'input','kind':'parquet','path':self.meta['storage_path'],'expected_schema':self.schema,'expected_row_count':37})
    def test_no_credentials(self):
        store=Mock();store.direct_source.return_value=self.meta
        request=bind_leased_direct_inputs(store,self.worker,'actor',self.run,self.graph)
        self.assertEqual(request['sources'][0]['path'],self.meta['storage_path'])
        store.direct_source_target.assert_not_called()
    def test_unleased_denied(self):
        with self.assertRaises(PermissionError):
            bind_native_direct_inputs('actor',self.run,self.graph,lambda *_: self.meta,Mock())
    def test_bad_metadata(self):
        for key,value in [('row_policy_enabled',True),('access_mode','STORED'),('storage_path',self.upstream+'/output-6'),('storage_path','../output-0'),('dataset_version',True),('restriction',{'protected':True})]:
            with self.subTest(key=key),self.assertRaises(ValueError):
                bind_native_parquet_source(self.source,{**self.meta,key:value})
    def test_wrong_version_denied(self):
        metadata=copy.deepcopy(self.meta);metadata['snapshot']['output_version_id']=str(uuid.uuid4())
        with self.assertRaises(ValueError):bind_native_parquet_source(self.source,metadata)
    def test_stored_path_remains_strict(self):
        metadata={**self.meta,'object_status':'NATIVE_STORED_DATASET','access_mode':'STORED'}
        with self.assertRaises(ValueError):bind_native_parquet_source(self.source,metadata)
    def test_external_destination_still_disabled(self):
        graph=copy.deepcopy(self.graph);graph['outputs'][0]['destination']={}
        store=Mock();store.direct_source.return_value=self.meta
        with self.assertRaises(ValueError):bind_leased_direct_inputs(store,self.worker,'actor',self.run,graph)
        store.direct_source_target.assert_not_called()
