import unittest
import uuid
from unittest.mock import Mock,patch
from flask import Flask
from app.routes import c1_studio_native_chart_query_api as api

ACTOR=str(uuid.uuid4())
DATASET=str(uuid.uuid4())
CONNECTION=str(uuid.uuid4())
SPEC={'dataset_id':DATASET,'dataset_kind':'DIRECT','dimension':'category','measure':'',
      'series':'','aggregation':'count','chart_type':'bar','filters':[],'limit':10,'sort':'value_desc'}
SOURCE={'dataset_id':DATASET,'schema':'public','name':'synthetic','type':'BASE TABLE'}
CONTEXT={'connection_id':CONNECTION,'source':SOURCE,'token':'fixture',
         'restriction':{'protected':True,'column':'category','values':['a']}}

class NativeChartQueryTests(unittest.TestCase):
    def setUp(self):
        app=Flask(__name__);app.register_blueprint(api.native_chart_query_bp)
        self.client=app.test_client()
        env=patch.dict('os.environ',{'C1_STUDIO_NATIVE_CHART_QUERY':'YES_LOCAL_ONLY'})
        env.start();self.addCleanup(env.stop)

    def test_direct_query_rechecks_access_after_full_aggregation(self):
        result={'rows':[{'dimension':'a','series':None,'value':2}],'is_sample':False,'source_kind':'DIRECT'}
        with patch.object(api,'_principal',return_value=ACTOR),patch.object(api,'_mutating'), \
             patch.object(api,'sql_dataset_context',return_value=CONTEXT), \
             patch.object(api,'recheck_sql_dataset') as recheck, \
             patch.object(api,'_runtime_body',return_value={'connector_type':'postgresql'}), \
             patch.object(api,'_target',return_value=object()), \
             patch('app.services.studio_chart_postgresql.execute_postgresql_chart',return_value=result) as execute:
            response=self.client.post('/api/studio/native-chart-query',json=SPEC)
        self.assertEqual(response.status_code,200)
        self.assertEqual(response.json['data'],result)
        self.assertEqual(execute.call_args.kwargs['row_access'].allowed_values, ('a',))
        recheck.assert_called_once_with(ACTOR,DATASET,CONTEXT)

    def test_revoked_access_never_returns_aggregation(self):
        with patch.object(api,'_principal',return_value=ACTOR),patch.object(api,'_mutating'), \
             patch.object(api,'sql_dataset_context',return_value=CONTEXT), \
             patch.object(api,'recheck_sql_dataset',side_effect=PermissionError), \
             patch.object(api,'_runtime_body',return_value={'connector_type':'postgresql'}), \
             patch.object(api,'_target',return_value=object()), \
             patch('app.services.studio_chart_postgresql.execute_postgresql_chart',return_value={'rows':[{'secret':1}]}):
            response=self.client.post('/api/studio/native-chart-query',json=SPEC)
        self.assertEqual(response.status_code,403)
        self.assertNotIn('secret',str(response.json))

    def test_invalid_session_or_csrf_cannot_query(self):
        with patch.object(api,'_principal',side_effect=PermissionError('AUTH_REQUIRED')):
            self.assertEqual(self.client.post('/api/studio/native-chart-query',json=SPEC).status_code,401)
        with patch.object(api,'_principal',return_value=ACTOR),patch.object(api,'sql_dataset_context') as lookup:
            self.assertEqual(self.client.post('/api/studio/native-chart-query',json=SPEC).status_code,403)
            lookup.assert_not_called()

    def test_parquet_uses_native_store_and_rechecks(self):
        spec={**SPEC,'dataset_kind':'PARQUET'}
        store=Mock();store.output.return_value={'run_id':'fixture'}
        with patch.object(api,'_principal',return_value=ACTOR),patch.object(api,'_mutating'), \
             patch.object(api,'NativePipelineOutputs',return_value=store), \
             patch.object(api,'execute_parquet_chart',return_value={'rows':[],'is_sample':False}) as execute:
            response=self.client.post('/api/studio/native-chart-query',json=spec)
        self.assertEqual(response.status_code,200)
        self.assertIs(execute.call_args.kwargs['store'],store)
        self.assertTrue(execute.call_args.kwargs['recheck'])

    def test_parquet_columns_recheck_and_reject_revoked_access(self):
        store=Mock();store.output.side_effect=[{'schema_json':'{"fields":[{"name":"category","type":"string"}]}'},PermissionError('DATA_STUDIO_FORBIDDEN')]
        with patch.object(api,'_principal',return_value=ACTOR),patch.object(api,'NativePipelineOutputs',return_value=store):
            response=self.client.get(f'/api/studio/native-chart-query/datasets/{DATASET}/columns?kind=PARQUET')
        self.assertEqual(response.status_code,403)
        self.assertNotIn('category',str(response.json))
        self.assertEqual(store.output.call_count,2)

    def test_direct_columns_recheck_connection_and_dataset(self):
        connection=Mock()
        with patch.object(api,'_principal',return_value=ACTOR),patch.object(api,'sql_dataset_context',return_value=CONTEXT), \
             patch.object(api,'recheck_sql_dataset') as recheck, \
             patch.object(api,'_runtime_body',return_value={'connector_type':'postgresql'}), \
             patch.object(api,'_target',return_value=object()),patch('app.connectors.postgresql_adapter._connect',return_value=connection), \
             patch('app.connectors.postgresql_adapter._object_metadata',return_value=(1,[{'name':'category','type':'text'}],[])):
            response=self.client.get(f'/api/studio/native-chart-query/datasets/{DATASET}/columns?kind=DIRECT')
        self.assertEqual(response.status_code,200)
        self.assertEqual(response.json['data']['columns'],[{'name':'category','type':'text'}])
        recheck.assert_called_once_with(ACTOR,DATASET,CONTEXT)
