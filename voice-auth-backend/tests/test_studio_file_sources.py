import io
import os
import tempfile
import unittest
import uuid
from pathlib import Path
from unittest.mock import patch
from werkzeug.datastructures import FileStorage
from flask import Flask
from app.services import studio_file_sources as files
from app.routes import studio_file_sources_api as api
from app.integration_runtime.files import FileSourceError

ACTOR=str(uuid.uuid4())
class FileSourceTests(unittest.TestCase):
    def setUp(self):
        self.temp=tempfile.TemporaryDirectory();self.addCleanup(self.temp.cleanup)
        env=patch.dict(os.environ,{'STUDIO_FILE_SOURCE_ROOT':self.temp.name});env.start();self.addCleanup(env.stop)
    def file(self,content=b'id,name\n001,Ana\n',filename='test.csv',mime='text/csv'):
        return FileStorage(stream=io.BytesIO(content),filename=filename,content_type=mime)
    def test_upload_opaque_reference_preview_and_cross_owner_isolation(self):
        result=files.upload(ACTOR,self.file(),{},False)
        self.assertEqual(result['preview']['rows'],[['001','Ana']]);self.assertNotIn('path',result)
        source=result['source_id']
        with self.assertRaises(FileSourceError):files.get(str(uuid.uuid4()),source)
        bound=files.bind(ACTOR,{'id':'source','file_source_id':source,'schema':result['columns']})
        self.assertTrue(Path(bound['path']).is_file());self.assertNotIn('owner',bound)
    def test_replacement_is_immutable_and_schema_compatible(self):
        first=files.upload(ACTOR,self.file(),{},True);source=first['source_id']
        original=files.bind(ACTOR,{'id':'source','file_source_id':source,'schema':first['columns']})['path']
        files.upload(ACTOR,self.file(b'id,name\n002,Bob\n'),{},True,source)
        self.assertEqual(Path(original).read_text(),'id,name\n001,Ana\n')
        with self.assertRaisesRegex(FileSourceError,'SCHEMA_CHANGED'):
            files.upload(ACTOR,self.file(b'other\nvalue\n'),{},True,source)
    def test_expiry_limits_and_mime_spoofing(self):
        first=files.upload(ACTOR,self.file(),{},False)
        with patch('time.time',return_value=first['expires_at']+1):
            with self.assertRaisesRegex(FileSourceError,'EXPIRED'):files.get(ACTOR,first['source_id'])
        with patch.dict(os.environ,{'STUDIO_FILE_UPLOAD_MAX_BYTES':'5'}):
            with self.assertRaisesRegex(FileSourceError,'TOO_LARGE'):files.upload(ACTOR,self.file(),{})
        with self.assertRaises(FileSourceError):files.upload(ACTOR,self.file(filename='test.xlsx'),{})
    def test_cleanup_removes_expired_one_time_sources_but_preserves_reusable(self):
        first=files.upload(ACTOR,self.file(),{},False);second=files.upload(ACTOR,self.file(),{},True)
        self.assertEqual(files.cleanup(first['expires_at']+3601),1)
        self.assertTrue(files.get(ACTOR,second['source_id'])['reusable'])
    def test_upload_requires_login_and_csrf(self):
        app=Flask(__name__);app.register_blueprint(api.studio_file_sources_bp);client=app.test_client()
        with patch.object(api,'_principal',side_effect=PermissionError('AUTH_REQUIRED')),patch.object(files,'upload') as upload:
            self.assertEqual(client.post('/api/studio/file-sources').status_code,401)
        upload.assert_not_called()
        with patch.object(api,'_principal',return_value=ACTOR),patch.object(api,'_mutating',side_effect=PermissionError('CSRF_ORIGIN_REJECTED')):
            self.assertEqual(client.post('/api/studio/file-sources').status_code,403)
    def test_multipart_upload_returns_preview_and_bounded_size_error(self):
        app=Flask(__name__);app.register_blueprint(api.studio_file_sources_bp);client=app.test_client()
        with patch.object(api,'_principal',return_value=ACTOR),patch.object(api,'_mutating'):
            response=client.post('/api/studio/file-sources',data={'file':(io.BytesIO(b'id\n001\n'),'input.csv','text/csv'),'options':'{}','reusable':'true'})
            self.assertEqual(response.status_code,201);self.assertTrue(response.json['data']['reusable'])
            self.assertNotIn('owner',response.json['data']);self.assertEqual(response.headers['Cache-Control'],'no-store')
            with patch.dict(os.environ,{'STUDIO_FILE_UPLOAD_MAX_BYTES':'2'}):
                response=client.post('/api/studio/file-sources',data={'file':(io.BytesIO(b'id\n001\n'),'input.csv','text/csv')})
                self.assertEqual(response.status_code,413)
