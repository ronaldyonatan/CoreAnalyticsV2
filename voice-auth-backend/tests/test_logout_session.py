import unittest
from unittest.mock import patch
from flask import Flask
from app.services import auth_api, session_security

class LogoutSessionTests(unittest.TestCase):
    def setUp(self):
        app = Flask(__name__)
        app.register_blueprint(auth_api.auth_bp)
        self.client = app.test_client()
        self.client.set_cookie('core_session', 'session-token')
        self.client.set_cookie('core_csrf', 'csrf-token')
        self.headers = {'Origin': 'http://localhost:5173', 'X-CSRF-Token': 'csrf-token'}

    def post_logout(self, **kwargs):
        return self.client.post('/api/auth/logout', base_url='http://localhost:5173', headers=kwargs.get('headers', self.headers))

    @patch.dict('os.environ', {'CORE_ALLOWED_BROWSER_ORIGINS': '', 'CORE_SESSION_COOKIE_SECURE': 'false'})
    def test_logout_revokes_and_clears_session_on_same_origin_with_port(self):
        state = {'active': True}
        def revoke(**_):
            state['active'] = False
            return {'data': [{'success': True, 'code': 'SESSION_REVOKED'}]}
        def validate(**_):
            return {'data': [{'success': True, 'code': 'SESSION_VALID', 'user_id': 'user-id'}]} if state['active'] else {'data': []}
        with patch.object(session_security.core_api, 'revoke_user_session', side_effect=revoke), \
             patch.object(session_security.core_api, 'validate_user_session', side_effect=validate), \
             patch.object(auth_api.core_api, 'get_user_access', return_value={'data': [{'success': True, 'groups_json': '[]', 'menus_json': '[]'}]}):
            self.assertEqual(self.client.get('/api/auth/session', base_url='http://localhost:5173').status_code, 200)
            response = self.post_logout()
            self.assertEqual(response.status_code, 200)
            self.assertEqual(response.json['code'], 'LOGGED_OUT')
            self.assertFalse(state['active'])
            self.assertIsNone(self.client.get_cookie('core_session'))
            self.assertIsNone(self.client.get_cookie('core_csrf'))
            self.assertEqual(self.client.get('/api/auth/session', base_url='http://localhost:5173').status_code, 401)

    @patch.dict('os.environ', {'CORE_ALLOWED_BROWSER_ORIGINS': ''})
    def test_invalid_origin_or_failed_revoke_never_reports_success(self):
        self.assertEqual(self.post_logout(headers={'Origin': 'http://other.test', 'X-CSRF-Token': 'csrf-token'}).status_code, 403)
        with patch.object(auth_api, 'revoke_current_session', return_value=False):
            response = self.post_logout()
        self.assertEqual(response.status_code, 503)
        self.assertEqual(response.json['code'], 'SESSION_REVOKE_FAILED')
        self.assertIsNotNone(self.client.get_cookie('core_session'))
