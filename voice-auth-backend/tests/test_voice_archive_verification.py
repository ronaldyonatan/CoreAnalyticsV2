import io
import unittest
from unittest.mock import patch
from flask import Flask
from app.routes import voice_auth_api as routes

USER = '11111111-1111-4111-8111-111111111111'
OTHER = '22222222-2222-4222-8222-222222222222'

class ArchiveVoiceVerificationTests(unittest.TestCase):
    def setUp(self):
        app = Flask(__name__)
        app.register_blueprint(routes.voice_auth_bp)
        self.client = app.test_client()

    def request_with_result(self, result, *, session=True, csrf=True, allowed=True):
        access = {'menus': [{'route_key': 'executive_briefing'}] if allowed else []}
        with patch.object(routes, 'current_session', return_value={'user_id': USER} if session else None), \
             patch.object(routes, 'valid_csrf', return_value=csrf), \
             patch.object(routes, 'get_user_access_profile', return_value=access), \
             patch.object(routes.identification_service, 'identify_from_file', return_value=result):
            return self.client.post('/api/voice/verify-archive', data={'audio': (io.BytesIO(b'fake audio'), 'sample.webm')})

    def test_only_verified_current_user_can_pass(self):
        self.assertEqual(self.request_with_result({'success': True, 'decision': 'VERIFIED', 'user': {'user_id': USER}}).status_code, 200)
        self.assertEqual(self.request_with_result({'success': True, 'decision': 'VERIFIED', 'user': {'user_id': OTHER}}).status_code, 403)
        self.assertEqual(self.request_with_result({'success': False, 'decision': 'UNKNOWN', 'user': None}).status_code, 403)

    def test_session_csrf_and_access_are_required(self):
        self.assertEqual(self.request_with_result({}, session=False).status_code, 401)
        self.assertEqual(self.request_with_result({}, csrf=False).status_code, 403)
        self.assertEqual(self.request_with_result({}, allowed=False).status_code, 403)

    def test_service_failure_is_not_verified(self):
        with patch.object(routes, 'current_session', return_value={'user_id': USER}), \
             patch.object(routes, 'valid_csrf', return_value=True), \
             patch.object(routes, 'get_user_access_profile', side_effect=RuntimeError('unavailable')):
            self.assertEqual(self.client.post('/api/voice/verify-archive', data={'audio': (io.BytesIO(b'a'), 'sample.webm')}).status_code, 503)

if __name__ == '__main__': unittest.main()
