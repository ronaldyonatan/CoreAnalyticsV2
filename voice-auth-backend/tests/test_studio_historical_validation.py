import hashlib
import hmac
import json
import unittest
import tempfile
import os
from pathlib import Path
from contextlib import contextmanager
from unittest.mock import patch

# The service imports runtime dependencies; the backend test environment supplies them.
from app.services import studio_historical_validation as service

ACTOR='397ebb69-2aab-4bb0-89b6-731c1b95ab13'
DATASET='f2ac5dc9-967b-4b2d-952e-ff4d272ff0c5'

class Cursor:
    def fetchone(self): return ({'success':True,'data':None},)
class Connection:
    def __init__(self): self.calls=[]
    def execute(self,*args): self.calls.append(args); return Cursor()

class HistoricalGatewayTests(unittest.TestCase):
    @unittest.skipUnless(os.getenv('TEST_OSS_CANDIDATES')=='1','isolated OSS integration')
    @patch.dict(os.environ, STUDIO_PARQUET_STORAGE='oss', STUDIO_OSS_CANDIDATES='1')
    def test_pic_approval_promotes_before_commit_and_rolls_back_on_failure(self):
        conn=Connection()
        steps=[]
        @contextmanager
        def connect(**kwargs):
            try:
                yield conn
                steps.append('commit')
            except Exception:
                steps.append('rollback')
                raise
        fields={'candidate_output_id':DATASET,'generation':2,'approve':True}
        with patch.object(service,'identity_connect',connect),patch.object(service,'_key',return_value=b'x'*32), \
             patch('oss_parquet_storage.configured_storage',return_value='fixture'), \
             patch('oss_parquet_storage.finish_activation') as finish:
            finish.side_effect=lambda *_: steps.append('promote')
            service.control(ACTOR,DATASET,'DECIDE',fields=fields)
            finish.assert_called_once_with(conn,'fixture',DATASET)
            self.assertEqual(steps,['promote','commit'])
            finish.side_effect=OSError('unavailable')
            with self.assertRaises(OSError):
                service.control(ACTOR,DATASET,'DECIDE',fields=fields)
            self.assertEqual(steps[-1],'rollback')
            service.control(ACTOR,DATASET,'DECIDE',fields=dict(fields,approve=False))
            self.assertEqual(finish.call_count,2)

    def test_signature_binds_actor_dataset_nonce_and_exact_payload(self):
        conn=Connection()
        @contextmanager
        def connect(**kwargs): yield conn
        with patch.object(service,'identity_connect',connect),patch.object(service,'_key',return_value=b'x'*32):
            result=service.control(ACTOR,DATASET,'VIEW')
        self.assertTrue(result['success'])
        actor,dataset,epoch,nonce,payload,signature=conn.calls[-1][1]
        context=f'{actor}|DATASET|{dataset}|{epoch}|{nonce}'
        self.assertEqual(signature,hmac.new(b'x'*32,f'historical-validation-v1|{context}|{payload}'.encode(),hashlib.sha256).hexdigest())
        self.assertEqual(json.loads(payload),{'action':'VIEW'})
        self.assertEqual(len(conn.calls),1)

    def test_write_op_explicitly_requests_writable_transaction(self):
        conn=Connection()
        @contextmanager
        def connect(**kwargs): yield conn
        with patch.object(service,'identity_connect',connect),patch.object(service,'_key',return_value=b'x'*32):
            service.control(ACTOR,DATASET,'ENABLE',fields={'keys':['id'],'date_column':'day','grace_days':0,'reviewer_user_id':ACTOR})
        self.assertEqual(conn.calls[0][0],'SET TRANSACTION READ WRITE')
        self.assertEqual(json.loads(conn.calls[1][1][4])['action'],'ENABLE')

    def test_invalid_action_and_fields_are_rejected_before_database(self):
        for action,fields in [('COMPLETE',{}),('VIEW',{'action':'ENABLE'}),('ENABLE',{})]:
            with self.subTest(action=action),self.assertRaises(ValueError): service.control(ACTOR,DATASET,action,fields=fields)

    def test_audit_read_rechecks_authorization_after_private_reader(self):
        audit='11111111-1111-4111-8111-111111111111'
        authorization={'success':True,'data':{'audit_id':audit,'sha256':'a'*64,'size_bytes':123}}
        class Response:
            status_code=200
            def __enter__(self): return self
            def __exit__(self,*args): pass
            def iter_content(self,size):
                yield json.dumps({'success':True,'data':{'offset':0,'limit':50,'total':0,'items':[]}}).encode()
        class Session:
            def __enter__(self): return self
            def __exit__(self,*args): pass
            def post(self,*args,**kwargs): return Response()
        with tempfile.TemporaryDirectory() as temp:
            token=Path(temp)/'token';token.write_text('a'*64)
            with patch.dict(os.environ,{'STUDIO_PARQUET_READER_URL':'http://localhost:8090','STUDIO_PARQUET_READER_TOKEN_FILE':str(token)}),patch.object(service.requests,'Session',return_value=Session()),patch.object(service,'control',side_effect=[authorization,authorization]) as control:
                self.assertEqual(service.audit_page(ACTOR,DATASET,audit)['total'],0)
                self.assertEqual(control.call_count,2)
            with patch.dict(os.environ,{'STUDIO_PARQUET_READER_URL':'http://localhost:8090','STUDIO_PARQUET_READER_TOKEN_FILE':str(token)}),patch.object(service.requests,'Session',return_value=Session()),patch.object(service,'control',side_effect=[authorization,{'success':False}]):
                with self.assertRaises(PermissionError): service.audit_page(ACTOR,DATASET,audit)

if __name__=='__main__': unittest.main()
