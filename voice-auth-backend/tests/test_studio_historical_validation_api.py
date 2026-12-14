import unittest
from unittest.mock import patch
from flask import Flask
from app.routes import studio_historical_validation_api as api
from app.studio_native_runtime import register_native_studio

DATASET='f2ac5dc9-967b-4b2d-952e-ff4d272ff0c5'
AUDIT='11111111-1111-4111-8111-111111111111'


class HistoricalApiTests(unittest.TestCase):
    def setUp(self):
        app=Flask(__name__);app.register_blueprint(api.historical_validation_bp);self.client=app.test_client()
    def test_disabled_by_default(self):
        with patch.dict('os.environ',{},clear=True):
            self.assertEqual(self.client.get('/api/studio/historical-validation/'+DATASET).status_code,503)
            self.assertEqual(self.client.get('/api/studio/historical-validation/overview').status_code,503)
    def test_overview_requires_actor_and_accepts_no_scope_overrides(self):
        url='/api/studio/historical-validation/overview'
        with patch.dict('os.environ',{'STUDIO_HISTORICAL_VALIDATION_LOCAL':'YES_LOCAL_ONLY'}):
            self.assertEqual(self.client.get(url).status_code,403)
            with patch.object(api,'_principal',return_value=DATASET), patch.object(
                api.validation,'overview',return_value={'success':True,'data':{'datasets':[]}}
            ) as read:
                self.assertEqual(self.client.get(url+'?actor='+AUDIT).status_code,400)
                read.assert_not_called()
                self.assertEqual(self.client.get(url).get_json()['data'],{'datasets':[]})
                read.assert_called_once_with(DATASET)
    def test_review_post_passes_local_fence_and_checks_csrf(self):
        app = Flask(__name__)
        register_native_studio(app)
        client = app.test_client()
        url = '/api/studio/historical-validation/' + DATASET + '/audit/' + AUDIT + '/review'
        body = {'row_index': 4, 'reviewed': True}
        with patch.dict('os.environ', {'STUDIO_HISTORICAL_VALIDATION_LOCAL':'YES_LOCAL_ONLY'}), \
             patch.object(api, '_principal', return_value=DATASET), \
             patch.object(api, '_mutating', side_effect=PermissionError('csrf')):
            self.assertEqual(client.post(url, json=body).status_code, 403)
        with patch.dict('os.environ', {'STUDIO_HISTORICAL_VALIDATION_LOCAL':'YES_LOCAL_ONLY'}), \
             patch.object(api, '_principal', return_value=DATASET), patch.object(api, '_mutating'), \
             patch.object(api.validation, 'audit_page', return_value={'items':[{}]}), \
             patch.object(api.validation, 'row_review', return_value={'success':True,'data':{'items':[4],'total':1}}) as review:
            self.assertEqual(client.post(url, json=body).status_code, 200)
            self.assertEqual(review.call_args.args[-2:], ('MARK', 4))
    def test_review_requires_csrf_and_preserves_stale_conflict(self):
        body={'candidate_output_id':AUDIT,'generation':2,'approve':True}
        with patch.dict('os.environ',{'STUDIO_HISTORICAL_VALIDATION_LOCAL':'YES_LOCAL_ONLY'}),patch.object(api,'_principal',return_value=DATASET),patch.object(api,'_mutating',side_effect=PermissionError('csrf')):
            self.assertEqual(self.client.post('/api/studio/historical-validation/'+DATASET+'/decision',json=body).status_code,403)
        with patch.dict('os.environ',{'STUDIO_HISTORICAL_VALIDATION_LOCAL':'YES_LOCAL_ONLY'}),patch.object(api,'_principal',return_value=DATASET),patch.object(api,'_mutating'),patch.object(api.validation,'control',return_value={'success':False,'code':'VALIDATION_DECISION_CONFLICT'}):
            self.assertEqual(self.client.post('/api/studio/historical-validation/'+DATASET+'/decision',json=body).status_code,409)
    def test_audit_rejects_unexpected_parameters(self):
        with patch.dict('os.environ',{'STUDIO_HISTORICAL_VALIDATION_LOCAL':'YES_LOCAL_ONLY'}),patch.object(api,'_principal',return_value=DATASET):
            self.assertEqual(self.client.get('/api/studio/historical-validation/'+DATASET+'/audit/'+AUDIT+'?path=/etc/passwd').status_code,400)
    def test_history_validates_cursor_and_checks_access(self):
        with patch.dict('os.environ',{'STUDIO_HISTORICAL_VALIDATION_LOCAL':'YES_LOCAL_ONLY'}),patch.object(api,'_principal',return_value=DATASET),patch.object(api.validation,'history_page',return_value={'success':True,'data':{'items':[],'next_before':None}}) as call:
            self.assertEqual(self.client.get('/api/studio/historical-validation/'+DATASET+'/history?before=42').status_code,200)
            self.assertEqual(call.call_args.kwargs['before'],42)
            self.assertEqual(self.client.get('/api/studio/historical-validation/'+DATASET+'/history?before=-1').status_code,400)
            self.assertEqual(self.client.get('/api/studio/historical-validation/'+DATASET+'/history?before=1&before=2').status_code,400)
    def test_prepare_requires_csrf_and_valid_configuration(self):
        body={'keys':['id'],'date_column':'day','grace_days':0,'reviewer_user_id':DATASET}
        with patch.dict('os.environ',{'STUDIO_HISTORICAL_VALIDATION_LOCAL':'YES_LOCAL_ONLY'}),patch.object(api,'_principal',return_value=DATASET),patch.object(api,'_mutating',side_effect=PermissionError('csrf')):
            self.assertEqual(self.client.post('/api/studio/historical-validation/'+DATASET+'/prepare',json=body).status_code,403)
        with patch.dict('os.environ',{'STUDIO_HISTORICAL_VALIDATION_LOCAL':'YES_LOCAL_ONLY'}),patch.object(api,'_principal',return_value=DATASET),patch.object(api,'_mutating'),patch.object(api.validation,'control',return_value={'success':False,'code':'VALIDATION_WORKER_UNAVAILABLE'}):
            self.assertEqual(self.client.post('/api/studio/historical-validation/'+DATASET+'/prepare',json=body).status_code,409)
            self.assertEqual(self.client.post('/api/studio/historical-validation/'+DATASET+'/prepare',json={**body,'grace_days':True}).status_code,400)
        with patch.dict('os.environ',{'STUDIO_HISTORICAL_VALIDATION_LOCAL':'YES_LOCAL_ONLY'}),patch.object(api,'_principal',return_value=DATASET),patch.object(api,'_mutating'),patch.object(api.validation,'control',return_value={'success':True}) as call:
            self.assertEqual(self.client.post('/api/studio/historical-validation/'+DATASET+'/prepare',json={**body,'reviewer_user_id':'SELF'}).status_code,200)
            self.assertEqual(call.call_args.kwargs['fields']['reviewer_user_id'],DATASET)


if __name__=='__main__': unittest.main()
