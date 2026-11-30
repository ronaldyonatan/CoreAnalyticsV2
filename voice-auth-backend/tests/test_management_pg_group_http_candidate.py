"""Offline HTTP contract tests; no external database, no active app modification."""
import os
import unittest
from unittest.mock import patch
from flask import Flask

from app.routes.management_pg_group_http_candidate import create_isolated_group_blueprint
from app.services.management_pg_group_candidate import GroupCandidateDenied

ACTOR = '11111111-1111-4111-8111-111111111111'
SESSION = '22222222-2222-4222-8222-222222222222'
GROUP = '33333333-3333-4333-8333-333333333333'


class FakeAdapter:
    def __init__(self):
        self.calls = []
        self.fail = False

    def _handle(self, method, **kw):
        self.calls.append((method, kw))
        if self.fail:
            raise GroupCandidateDenied('DENIED')
        data = {'success': True, 'code': {
            'create_group': 'GROUP_CREATED', 'update_group': 'GROUP_UPDATED',
            'set_group_active': 'GROUP_STATUS_UPDATED',
            'save_user_groups': 'USER_GROUP_SAVED', 'save_group_menus': 'GROUP_MENU_SAVED',
        }[method], 'group_id': GROUP, 'group_code': 'TEST_GROUP',
            'group_name': 'Test Group', 'is_active': True,
            'user_id': ACTOR, 'group_count': 0, 'menu_count': 0}
        return {'data': [data]}

    def create_group(self, **kw): return self._handle('create_group', **kw)
    def update_group(self, **kw): return self._handle('update_group', **kw)
    def set_group_active(self, **kw): return self._handle('set_group_active', **kw)
    def save_user_groups(self, **kw): return self._handle('save_user_groups', **kw)
    def save_group_menus(self, **kw): return self._handle('save_group_menus', **kw)


class CandidateHTTPTests(unittest.TestCase):
    def setUp(self):
        self.adapter = FakeAdapter()
        self.verified_cookie = None
        self.identity = {'database': 'coreanalytics_c1_test', 'user_id': ACTOR, 'session_id': SESSION}
        def verifier(cookie):
            self.verified_cookie = cookie
            return self.identity
        app = Flask(__name__)
        app.register_blueprint(create_isolated_group_blueprint(
            verify_pg_test_session=verifier, adapter=self.adapter))
        self.client = app.test_client()
        self.client.set_cookie('core_session', 'pg.test-token')
        self.client.set_cookie('core_csrf', 'csrf123')
        self.env = patch('app.routes.management_pg_group_http_candidate._candidate_enabled', return_value=True)
        self.env.start()
        self.addCleanup(self.env.stop)

    def call(self, method, path, body=None, headers=None):
        h = {'Origin': 'http://localhost:5011', 'X-CSRF-Token': 'csrf123'}
        if headers: h.update(headers)
        return self.client.open(path, method=method, json=body, headers=h,
                                base_url='http://localhost:5011', environ_overrides={'REMOTE_ADDR': '127.0.0.1'})

    def test_default_dormant(self):
        with patch('app.routes.management_pg_group_http_candidate._candidate_enabled', return_value=False):
            out = self.call('POST', '/api/management/groups', {'group_name': 'Test'})
        self.assertEqual(out.status_code, 503)
        self.assertEqual(self.adapter.calls, [])

    def test_reject_beam_cookie(self):
        self.client.set_cookie('core_session', 'beam-token')
        out = self.call('POST', '/api/management/groups', {'group_name': 'Test'})
        self.assertEqual(out.status_code, 401)
        self.assertEqual(self.adapter.calls, [])

    def test_reject_cross_database_identity(self):
        self.identity = {**self.identity, 'database': 'coreanalytics'}
        out = self.call('POST', '/api/management/groups', {'group_name': 'Test'})
        self.assertEqual(out.status_code, 401)
        self.assertEqual(self.adapter.calls, [])

    def test_reject_missing_csrf(self):
        out = self.call('POST', '/api/management/groups', {'group_name': 'Test'},
                        {'X-CSRF-Token': ''})
        self.assertEqual(out.status_code, 403)
        self.assertEqual(self.adapter.calls, [])

    def test_actor_and_session_not_taken_from_json(self):
        out = self.call('POST', '/api/management/groups', {'group_name': 'Test Group',
            'actor_id': GROUP, 'session_id': GROUP})
        self.assertEqual(out.status_code, 201)
        args = self.adapter.calls[0][1]
        self.assertEqual(args['actor_id'], ACTOR)
        self.assertEqual(args['session_id'], SESSION)

    def test_all_five_routes(self):
        requests = [('POST', '/api/management/groups', {'group_name': 'Test Group'}, 201),
            ('PUT', f'/api/management/groups/{GROUP}', {'group_name': 'Test Group'}, 200),
            ('PATCH', f'/api/management/groups/{GROUP}/status', {'is_active': True}, 200),
            ('PUT', f'/api/management/users/{ACTOR}/groups', {'group_ids': []}, 200),
            ('PUT', f'/api/management/groups/{GROUP}/menus', {'menu_ids': []}, 200)]
        for method, path, body, expected in requests:
            with self.subTest(path=path):
                out = self.call(method, path, body)
                self.assertEqual(out.status_code, expected, out.get_json())
                self.assertTrue(out.get_json()['success'])
        self.assertEqual(len(self.adapter.calls), 5)

    def test_invalid_payload_fails_before_adapter(self):
        out = self.call('PUT', f'/api/management/groups/{GROUP}/menus', {'menu_ids': 'invalid'})
        self.assertEqual(out.status_code, 400)
        self.assertEqual(self.adapter.calls, [])

    def test_domain_permission_denial(self):
        self.adapter.fail = True
        out = self.call('POST', '/api/management/groups', {'group_name': 'Test Group'})
        self.assertEqual(out.status_code, 403)
        self.assertEqual(out.get_json()['code'], 'GROUP_MANAGEMENT_WRITE_DENIED')

    def test_reject_remote_client(self):
        out = self.client.open('/api/management/groups', method='POST', json={'group_name': 'Test'},
            headers={'Origin':'http://localhost:5011', 'X-CSRF-Token':'csrf123'},
            base_url='http://localhost:5011', environ_overrides={'REMOTE_ADDR':'10.0.0.5'})
        self.assertEqual(out.status_code, 403)

if __name__ == '__main__':
    unittest.main()
