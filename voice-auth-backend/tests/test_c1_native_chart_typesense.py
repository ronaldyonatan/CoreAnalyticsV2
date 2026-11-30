import json
import unittest
from unittest.mock import Mock, patch
from flask import Flask
from app.connectors import typesense_source
from app.routes import c1_studio_native_chart_query_api as api
from app.services.studio_chart_query import ChartQueryError, parse_chart_spec
from app.services.studio_chart_typesense import execute_typesense_chart

ACTOR='00000000-0000-0000-0000-000000000001'
DATASET='00000000-0000-0000-0000-000000000002'
CONNECTION='00000000-0000-0000-0000-000000000003'
SOURCE={'dataset_id':DATASET,'schema':'typesense','name':'orders','type':'BASE TABLE'}
SPEC={'dataset_id':DATASET,'dataset_kind':'DIRECT','dimension':'category','measure':'amount','series':'',
      'aggregation':'sum','chart_type':'bar','filters':[],'sort':'dimension_asc','limit':10}


class NativeTypesenseChartTests(unittest.TestCase):
    def setUp(self):
        self.client=Mock()
        self.client.schema.return_value={'fields':[{'name':'category','type':'string'},
                                                    {'name':'amount','type':'int64'},
                                                    {'name':'tags','type':'string[]'}]}
        self.client.request.return_value=(200,b'\n'.join(json.dumps(row).encode() for row in [
            {'id':'1','category':'a','amount':4},{'id':'2','category':'a','amount':8},
            {'id':'3','category':'b','amount':100},{'id':'4','category':'b'}]))
        self.patcher=patch.object(typesense_source,'_client',return_value=self.client)
        self.patcher.start();self.addCleanup(self.patcher.stop)

    def test_aggregates_all_rows_and_filters_before_grouping(self):
        spec=parse_chart_spec({**SPEC,'filters':[{'column':'amount','operator':'gte','value':'5'}]})
        result=execute_typesense_chart(None,SOURCE,spec)
        self.assertEqual(result['rows'],[{'dimension':'a','series':None,'value':8.0},
                                         {'dimension':'b','series':None,'value':100.0}])
        self.assertFalse(result['is_sample']);self.assertFalse(result['truncated'])
        self.client.request.assert_called_once_with('GET','/collections/orders/documents/export')

    def test_limits_empty_kpi_and_invalid_fields(self):
        result=execute_typesense_chart(None,SOURCE,parse_chart_spec({**SPEC,'limit':1}))
        self.assertTrue(result['truncated']);self.assertEqual(result['rows'][0]['value'],12.0)
        self.client.request.return_value=(200,b'')
        result=execute_typesense_chart(None,SOURCE,parse_chart_spec({**SPEC,'chart_type':'kpi','dimension':'','aggregation':'count','measure':''}))
        self.assertEqual(result['rows'],[{'dimension':'Total','series':None,'value':0.0}])
        with self.assertRaisesRegex(ChartQueryError,'CHART_MEASURE_NOT_NUMERIC'):
            execute_typesense_chart(None,SOURCE,parse_chart_spec({**SPEC,'measure':'category'}))
        with self.assertRaisesRegex(ChartQueryError,'CHART_FILTER_VALUE_INVALID'):
            execute_typesense_chart(None,SOURCE,parse_chart_spec({**SPEC,'filters':[{'column':'amount','operator':'gt','value':'NaN'}]}))

    def test_numeric_aggregations_ignore_null_measure_values(self):
        for aggregation, expected in [('avg',[6.0,100.0]),('min',[4.0,100.0]),('max',[8.0,100.0])]:
            with self.subTest(aggregation=aggregation):
                result=execute_typesense_chart(None,SOURCE,parse_chart_spec({**SPEC,'aggregation':aggregation}))
                self.assertEqual([row['value'] for row in result['rows']],expected)
        result=execute_typesense_chart(None,SOURCE,parse_chart_spec({**SPEC,'aggregation':'count','measure':''}))
        self.assertEqual([row['value'] for row in result['rows']],[2.0,2.0])

    def test_refuses_oversized_collection_without_partial_aggregation(self):
        with patch.object(typesense_source,'MAX_DOCUMENTS',2), self.assertRaisesRegex(ChartQueryError,'CHART_SOURCE_LIMIT_EXCEEDED'):
            execute_typesense_chart(None,SOURCE,parse_chart_spec(SPEC))

    def test_native_api_columns_query_and_revoked_access(self):
        app=Flask(__name__);app.register_blueprint(api.native_chart_query_bp);client=app.test_client()
        env={'C1_STUDIO_NATIVE_CHART_QUERY':'YES_LOCAL_ONLY'}
        target={'connector_type':'typesense'}
        with patch.dict('os.environ',env),patch.object(api,'_principal',return_value=ACTOR),patch.object(api,'_mutating'), \
             patch.object(api,'sql_dataset_context',return_value=None), \
             patch.object(api,'_direct_dataset',return_value=(CONNECTION,SOURCE)), \
             patch.object(api,'runtime_call',side_effect=[{'success':True,'version':1},{'success':True},
                                                          {'success':True,'version':1},{'success':True},
                                                          {'success':True,'version':1},{'success':False}]), \
             patch.object(api,'_runtime_body',return_value=target),patch.object(api,'_target',return_value=None):
            columns=client.get(f'/api/studio/native-chart-query/datasets/{DATASET}/columns?kind=DIRECT')
            result=client.post('/api/studio/native-chart-query',json=SPEC)
            revoked=client.post('/api/studio/native-chart-query',json=SPEC)
        self.assertEqual(columns.status_code,200)
        self.assertIn('amount',[item['name'] for item in columns.json['data']['columns']])
        self.assertEqual(result.status_code,200);self.assertEqual(result.json['data']['rows'][0]['value'],12.0)
        self.assertEqual(revoked.status_code,403);self.assertNotIn('rows',str(revoked.json))
