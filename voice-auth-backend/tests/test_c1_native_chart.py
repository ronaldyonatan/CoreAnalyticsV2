import unittest
import json
import tempfile
import uuid
from pathlib import Path
from unittest.mock import Mock, patch
from flask import Flask
from app.routes import c1_studio_native_chart_api as api
from app.services import studio_imported_chart_parquet as imported
from app.services.studio_object_access import AccessError

ACTOR=str(uuid.uuid4());DATASET=str(uuid.uuid4());CHART=str(uuid.uuid4())
SPEC={'dataset_id':DATASET,'dataset_kind':'DIRECT','dimension':'category','measure':'','series':'',
      'aggregation':'count','chart_type':'bar','filters':[],'sort':'value_desc','limit':10}

class NativeChartTests(unittest.TestCase):
    def setUp(self):
        app=Flask(__name__);app.register_blueprint(api.native_chart_bp);self.client=app.test_client()
        env=patch.dict('os.environ',{'C1_STUDIO_NATIVE_CHARTS':'YES_LOCAL_ONLY'});env.start();self.addCleanup(env.stop)
    def test_validated_create_and_update(self):
        with patch.object(api,'_principal',return_value=ACTOR),patch.object(api,'_mutating'), \
             patch.object(api,'gateway',return_value=({'success':True},201)) as gateway:
            response=self.client.post('/api/studio/native-charts',json={'name':' Chart ','config':SPEC})
            self.assertEqual(response.status_code,201);self.assertEqual(gateway.call_args.kwargs['name'],'Chart')
            self.client.put(f'/api/studio/native-charts/{CHART}',json={'name':'Chart','config':SPEC,'expected_version':2})
            self.assertEqual(gateway.call_args.args[1],'UPDATE');self.assertEqual(gateway.call_args.kwargs['expected_version'],2)
    def test_invalid_body_or_csrf_never_reaches_database(self):
        with patch.object(api,'_principal',return_value=ACTOR),patch.object(api,'gateway') as gateway:
            self.assertEqual(self.client.post('/api/studio/native-charts',json={'name':'x','config':SPEC}).status_code,403)
            with patch.object(api,'_mutating'):
                self.assertEqual(self.client.put(f'/api/studio/native-charts/{CHART}',json={'name':'x','config':SPEC,'expected_version':True}).status_code,400)
            gateway.assert_not_called()

    def test_imported_preview_uses_signed_chart_checkpoint_and_rechecks_source_access(self):
        schema = {'type':'struct','fields':[{'name':'category','type':'string'}]}
        spec = {**SPEC,'dataset_kind':'PARQUET'}
        live = {'name':'Imported','version':1,'config':spec}
        ref = {'pipeline_id':str(uuid.uuid4()),'run_id':str(uuid.uuid4()),'version':2,
               'node_id':'out','output_version_id':DATASET,'row_count':1,
               'source_datasets':[str(uuid.uuid4())], 'schema':schema,'schema_digest':imported._digest(schema)}
        checkpoint = {**live,'chart_id':CHART,'document_digest':imported._digest(spec),'artifact':ref}
        source = {**ref,'schema_json':json.dumps(schema),'output_node_id':'out'}
        data = {'success':True,'data':{'rows':[{'dimension':'Test','value':1,'series':None}],
            'is_sample':False,'source_kind':'PARQUET','output_identity_verified':True}}
        response = Mock(status_code=200)
        response.__enter__ = Mock(return_value=response)
        response.__exit__ = Mock(return_value=False)
        response.iter_content.return_value=[json.dumps(data).encode()]
        with tempfile.TemporaryDirectory() as directory:
            token=Path(directory)/'token'
            token.write_text('a'*64)
            with patch.dict('os.environ',{'STUDIO_PARQUET_READER_URL':'http://127.0.0.1:8090',
                                         'STUDIO_PARQUET_READER_TOKEN_FILE':str(token)}), \
                 patch.object(api,'_principal',return_value=ACTOR), \
                 patch.object(imported,'read_checkpoint',return_value=[checkpoint]), \
                 patch.object(imported,'get_chart',return_value=live), \
                 patch.object(imported.pipeline_store,'output',return_value=source) as verify_output, \
                 patch.object(imported,'require_access',side_effect=['OWNER','OWNER','OWNER',AccessError('OBJECT_ACCESS_DENIED',403)]), \
                 patch('app.services.studio_chart_parquet.requests.Session') as sessions:
                post = sessions.return_value.__enter__.return_value.post
                post.return_value = response
                url=f'/api/studio/native-charts/imported/parquet/{CHART}/preview'
                self.assertEqual(self.client.get(url+'?path=override').status_code,400)
                allowed=self.client.get(url)
                self.assertEqual(allowed.status_code,200,allowed.json)
                self.assertEqual(allowed.json['data']['rows'][0]['value'],1)
                self.assertEqual(post.call_args.kwargs['json']['expected_output']['schema_digest'],ref['schema_digest'])
                denied=self.client.get(url)
                self.assertEqual(denied.status_code,403,denied.json)
                self.assertNotIn('data',denied.json)
                self.assertEqual(verify_output.call_count,4)
                verify_output.assert_called_with(ACTOR,DATASET,require_row_policy=True)
