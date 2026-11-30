"""Stage 1 lease binding tests; no database or external destination writes."""
import copy
import json
import unittest
import uuid
from unittest.mock import Mock, patch
from types import SimpleNamespace

from app.services import studio_native_pipeline_dispatcher as native
from app.services.studio_batch_bindings import bind_native_parquet_source


class NativeStoredPipelineBindingTests(unittest.TestCase):
    def setUp(self):
        self.run, self.dataset, self.worker, self.snapshot_run = (str(uuid.uuid4()) for _ in range(4))
        self.graph = {'sources':[{'id':'input','kind':'dataset','dataset_id':self.dataset}], 'nodes':[],
                      'outputs':[{'id':'output','name':'Trial','input':{'node':'input','port':'out'}}]}
        self.schema = {'type':'struct','fields':[{'name':'ID','type':'long','nullable':True,'metadata':{}}]}
        self.meta = {'object_status':'NATIVE_STORED_DATASET','access_mode':'STORED','source_kind':'PARQUET',
                     'row_policy_enabled':False,'restriction':{'protected':False},'dataset_version':1,
                     'storage_path':self.snapshot_run+'/output-0','snapshot':{'run_id':self.snapshot_run,
                     'output_version_id':str(uuid.uuid4()),'output_node_id':'output','row_count':37,
                     'schema_json':json.dumps(self.schema)}}

    def test_simple_pipeline_does_not_fetch_sql_credentials(self):
        store=Mock();store.direct_source.return_value=self.meta
        result=native.bind_leased_direct_inputs(store,self.worker,'actor',self.run,self.graph)
        self.assertEqual(result['sources'],[{'id':'input','kind':'parquet','path':self.meta['storage_path'],
                         'expected_schema':self.schema,'expected_row_count':37}])
        self.assertEqual(result['outputs'],self.graph['outputs'])
        store.direct_source.assert_called_once_with(self.worker,self.run,self.dataset)
        store.direct_source_target.assert_not_called()

    def test_snapshot_not_accepted_on_unleased_path(self):
        with self.assertRaises(PermissionError):
            native.bind_native_direct_inputs('actor',self.run,self.graph,lambda *_: self.meta,Mock())

    def test_bad_snapshot_rejected(self):
        for update in ({'row_policy_enabled':True},{'storage_path':'../outside'}, {'restriction':{'protected':True}},
                       {'dataset_version':True},{'snapshot':{**self.meta['snapshot'],'row_count':True}},
                       {'snapshot':{**self.meta['snapshot'],'output_node_id':'other'}}):
            with self.subTest(update=update), self.assertRaises(ValueError):
                bind_native_parquet_source(self.graph['sources'][0],{**self.meta,**update})

    def test_refresh_uses_existing_ingestion_path(self):
        store=Mock();store.direct_source.return_value={**self.meta,'source_kind':'RELATION',
            'connection_id':str(uuid.uuid4()),'connection_version':1}
        with patch.object(native,'bind_stored_ingest',return_value={'ingest':True}) as bind:
            self.assertEqual(native.bind_leased_direct_inputs(store,self.worker,'actor',self.run,self.graph),{'ingest':True})
            self.assertTrue(bind.call_args.kwargs['leased'])

    def test_external_destination_remains_denied(self):
        graph=copy.deepcopy(self.graph);graph['outputs'][0]['destination']={}
        store=Mock();store.direct_source.return_value=self.meta
        with self.assertRaises(ValueError):
            native.bind_leased_direct_inputs(store,self.worker,'actor',self.run,graph)
        store.direct_source_target.assert_not_called()

    def test_mixed_input_preserves_direct_binding(self):
        graph=copy.deepcopy(self.graph);other=str(uuid.uuid4())
        graph['sources'].append({'id':'direct','kind':'dataset','dataset_id':other})
        graph['outputs'].append({'id':'output2','name':'Direct','input':{'node':'direct','port':'out'}})
        direct={'object_status':'NATIVE_DIRECT_DATASET','access_mode':'DIRECT','source_kind':'RELATION',
                'connector_type':'sqlserver','connection_active':True,'row_policy_enabled':False,
                'connection_id':str(uuid.uuid4()),'source_schema':'dbo','source_name':'Sales'}
        target=Mock(return_value=object())
        connector=SimpleNamespace(validate_target=Mock(),bind_source=lambda source,*_: {'id':source['id'],'kind':'sqlserver'})
        with patch('app.services.studio_batch_bindings.resolve',return_value=connector):
            result=native.bind_native_direct_inputs('actor',self.run,graph,
                lambda _,dataset: self.meta if dataset==self.dataset else direct,target,leased_parquet=True)
        self.assertEqual([s['kind'] for s in result['sources']],['parquet','sqlserver'])
        target.assert_called_once_with('actor',direct['connection_id'])

    def test_denied_source_stops_before_credentials(self):
        store=Mock();store.direct_source.side_effect=PermissionError('DATASET_NOT_FOUND')
        with self.assertRaises(PermissionError):
            native.bind_leased_direct_inputs(store,self.worker,'actor',self.run,self.graph)
        store.direct_source_target.assert_not_called()


if __name__=='__main__':
    unittest.main()
