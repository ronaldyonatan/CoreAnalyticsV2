import unittest
import uuid
from unittest.mock import patch
from flask import Flask
from app.routes import c1_studio_native_dashboard_api as api

ACTOR=str(uuid.uuid4());DASH=str(uuid.uuid4())
DOC={'version':1,'cards':[],'style':{'background':'#000000','cardBackground':'#000000','textColor':'#ffffff'}}

class NativeDashboardDraftTests(unittest.TestCase):
    def setUp(self):
        app=Flask(__name__);app.register_blueprint(api.native_dashboard_bp);self.client=app.test_client()
        env=patch.dict('os.environ',{'C1_STUDIO_NATIVE_DASHBOARD_DRAFTS':'YES_LOCAL_ONLY'});env.start();self.addCleanup(env.stop)
    def test_create_and_versioned_update_validate_document(self):
        with patch.object(api,'_principal',return_value=ACTOR),patch.object(api,'_mutating'), \
             patch.object(api,'gateway',return_value=({'success':True},201)) as gateway:
            result=self.client.post('/api/studio/native-designer/dashboards',json={'name':' Draft ','document':DOC})
            self.assertEqual(result.status_code,201);self.assertEqual(gateway.call_args.kwargs['name'],'Draft')
            self.client.post('/api/studio/native-designer/dashboards',json={'name':'Draft','document':DOC,'dashboard_id':DASH})
            self.assertEqual(gateway.call_args.args[1],'CREATE');self.assertEqual(str(gateway.call_args.args[2]),DASH)
            self.assertEqual(self.client.post('/api/studio/native-designer/dashboards',json={'name':'Draft','document':DOC,'dashboard_id':'invalid'}).status_code,400)
            document_v2={'version':2,'pages':[{'id':str(uuid.uuid4()),'name':'Page 1'}],'cards':[],'frames':[],'blocks':[],'style':{'background':'#000000','textColor':'#ffffff'}}
            self.assertEqual(self.client.post('/api/studio/native-designer/dashboards',json={'name':'Draft','document':document_v2}).status_code,201)
            self.client.put(f'/api/studio/native-designer/dashboards/{DASH}',json={'name':'Draft','document':DOC,'expected_version':2})
            self.assertEqual(gateway.call_args.args[1],'UPDATE');self.assertEqual(gateway.call_args.kwargs['expected_version'],2)
    def test_invalid_document_or_csrf_cannot_reach_database(self):
        with patch.object(api,'_principal',return_value=ACTOR),patch.object(api,'gateway') as gateway:
            self.assertEqual(self.client.post('/api/studio/native-designer/dashboards',json={'name':'x','document':DOC}).status_code,403)
            with patch.object(api,'_mutating'):
                self.assertEqual(self.client.post('/api/studio/native-designer/dashboards',json={'name':'x','document':{}}).status_code,400)
                self.assertEqual(self.client.delete(f'/api/studio/native-designer/dashboards/{DASH}',json={'expected_version':True}).status_code,400)
            gateway.assert_not_called()

    def test_publication_mutation_validates_session_csrf_and_versions(self):
        path = f'/api/studio/native-designer/dashboards/{DASH}/publication'
        payload = {'expected_version': 1, 'expected_published_version': None}
        self.assertEqual(self.client.put(path, json=payload).status_code, 401)
        with patch.object(api, '_principal', return_value=ACTOR), patch.object(api, 'publication_gateway') as gateway:
            self.assertEqual(self.client.put(path, json=payload).status_code, 403)
            with patch.object(api, '_mutating'):
                self.assertEqual(self.client.put(path, json={'expected_version': 1}).status_code, 400)
                self.assertEqual(self.client.post(f'{path}/shares', json={'principal_type': 'USER', 'principal_id': 'invalid'}).status_code, 400)
                gateway.assert_not_called()
                gateway.return_value = ({'success': True}, 200)
                self.assertEqual(self.client.put(path, json=payload).status_code, 200)
                gateway.assert_called_once_with(ACTOR, 'PUBLISH', uuid.UUID(DASH), **payload)
