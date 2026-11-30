import unittest
import uuid
from unittest.mock import MagicMock,patch
from flask import Flask
from app.routes import c1_studio_native_schedule_api as api

ACTOR=str(uuid.uuid4());TARGET=str(uuid.uuid4())
BODY={'schedule_id':None,'schedule_name':'Test','target_type':'PIPELINE','target_id':TARGET,'pipeline_version':1,
      'frequency':'DAILY','interval_minutes':None,'time_of_day':'07:00','week_day':None,'month_day':None,'enabled':False}

class NativeScheduleTests(unittest.TestCase):
    def setUp(self):
        app=Flask(__name__);app.register_blueprint(api.native_schedule_bp);self.client=app.test_client()
        env=patch.dict('os.environ',{'C1_STUDIO_NATIVE_SCHEDULE_DRAFTS':'YES_LOCAL_ONLY',
                                     'C1_STUDIO_NATIVE_SCHEDULER_RUNTIME':'YES_LOCAL_ONLY'});env.start();self.addCleanup(env.stop)
    def test_save_uses_shared_validation_and_stays_inactive(self):
        with patch.object(api,'_principal',return_value=ACTOR),patch.object(api,'_mutating'), \
             patch.object(api,'gateway',return_value=({'success':True},201)) as gateway:
            response=self.client.post('/api/studio/native-scheduler',json=BODY)
        self.assertEqual(response.status_code,201)
        self.assertFalse(gateway.call_args.args[3]['enabled'])
    def test_enabled_or_stored_schedule_is_rejected_when_ingest_is_disabled(self):
        with patch.dict('os.environ', {'C1_STUDIO_NATIVE_PIPELINE_DIRECT':''}), patch.object(api,'_principal',return_value=ACTOR),patch.object(api,'_mutating'),patch.object(api,'gateway') as gateway:
            self.assertEqual(self.client.post('/api/studio/native-scheduler',json={**BODY,'enabled':True}).status_code,409)
            self.assertEqual(self.client.post('/api/studio/native-scheduler',json={**BODY,'target_type':'STORED','pipeline_version':None}).status_code,409)
            gateway.assert_not_called()
    def test_stored_schedule_uses_the_native_draft_gateway(self):
        stored = {**BODY, 'target_type':'STORED', 'pipeline_version':None}
        with patch.dict('os.environ', {'C1_STUDIO_NATIVE_PIPELINE_DIRECT':'YES_LOCAL_ONLY'}), \
             patch.object(api,'_principal',return_value=ACTOR),patch.object(api,'_mutating'), \
             patch.object(api,'gateway',return_value=({'success':True},201)) as gateway:
            response = self.client.post('/api/studio/native-scheduler',json=stored)
        self.assertEqual(response.status_code,201)
        self.assertEqual(gateway.call_args.args[3]['target_type'],'STORED')
        self.assertFalse(gateway.call_args.args[3]['enabled'])

    def test_csrf_denial_before_database(self):
        with patch.object(api,'_principal',return_value=ACTOR),patch.object(api,'gateway') as gateway:
            self.assertEqual(self.client.post('/api/studio/native-scheduler',json=BODY).status_code,403)
            gateway.assert_not_called()
    def test_toggle_signs_request_and_rejects_wrong_body(self):
        schedule_id=str(uuid.uuid4());connection=MagicMock();connection.__enter__.return_value=connection
        connection.execute.return_value.fetchone.return_value=({'success':True,'schedule_id':schedule_id,'enabled':True},)
        with patch.object(api,'_principal',return_value=ACTOR),patch.object(api,'_mutating'), \
             patch.object(api,'_key',return_value=b'x'*32),patch.object(api,'identity_connect',return_value=connection):
            self.assertEqual(self.client.post(f'/api/studio/native-scheduler/{schedule_id}/toggle',json={'enabled':1}).status_code,400)
            connection.execute.assert_not_called()
            response=self.client.post(f'/api/studio/native-scheduler/{schedule_id}/toggle',json={'enabled':True})
            self.assertEqual(response.status_code,200)
            args=connection.execute.call_args.args[1]
            self.assertEqual((args[0],str(args[1]),args[2]),(ACTOR,schedule_id,True))
            self.assertEqual(len(args[-1]),64)
