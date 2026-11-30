"""Regression test for the patched *real* management_bp; isolated, no DB or BEAM network.

Run from project root using .venv-c1-reconcile. No flags/environment are persisted.
HTTP tests use Flask test_client with mocked providers: no real server, database or BEAM request.
"""
import os
import unittest
from unittest.mock import patch
from flask import Flask

from app.routes import management_api as mod
from app.services.management_pg_group_candidate import GroupCandidateDenied

ACTOR = '11111111-1111-4111-8111-111111111111'
SESSION = '22222222-2222-4222-8222-222222222222'
GROUP = '33333333-3333-4333-8333-333333333333'

CASES = (
    ('POST', '/api/management/groups', {'group_name': 'C1 Test'}, 'create_group', 201, 'GROUP_CREATED'),
    ('PUT', '/api/management/groups/' + GROUP, {'group_name': 'C1 Test'}, 'update_group', 200, 'GROUP_UPDATED'),
    ('PATCH', '/api/management/groups/' + GROUP + '/status', {'is_active': True}, 'set_group_active', 200, 'GROUP_STATUS_UPDATED'),
    ('PUT', '/api/management/users/' + ACTOR + '/groups', {'group_ids': []}, 'save_user_groups', 200, 'USER_GROUP_SAVED'),
    ('PUT', '/api/management/groups/' + GROUP + '/menus', {'menu_ids': []}, 'save_group_menus', 200, 'GROUP_MENU_SAVED'),
)


def response_for(method):
    return {'data': [{'success': True, 'code': next(row[5] for row in CASES if row[3] == method),
        'group_id': GROUP, 'group_code': 'C1_TEST', 'group_name': 'C1 Test',
        'description': '', 'is_active': True, 'created_at': None, 'updated_at': None,
        'user_id': ACTOR, 'group_count': 0, 'menu_count': 0}]}


class Recorder:
    def __init__(self):
        self.calls = []
        self.failure = None
    def __getattr__(self, operation):
        if operation not in {r[3] for r in CASES}:
            raise AttributeError(operation)
        def invoke(**kwargs):
            self.calls.append((operation, kwargs))
            if self.failure is not None:
                raise self.failure
            return response_for(operation)
        return invoke


class MainManagementRoutesTests(unittest.TestCase):
    def setUp(self):
        if not hasattr(mod, '_c1_group_test_guard'):
            self.fail('Main management blueprint has not been patched')
        env = patch.dict(os.environ, {'CORE_C1_GROUP_PG_DATABASE': 'coreanalytics_c1_migration_test',
                                   'CORE_C1_GROUP_PG_HOST': '127.0.0.1',
                                   'CORE_C1_GROUP_PG_PORT': '5433'})
        env.start()
        self.addCleanup(env.stop)
        app = Flask(__name__)
        app.config['TESTING'] = True
        app.register_blueprint(mod.management_bp)
        self.client = app.test_client()
        self.beam = Recorder()
        self.pg = Recorder()
        self.identity = {'database': 'coreanalytics_c1_migration_test', 'user_id': ACTOR, 'session_id': SESSION}
        for target, value in (
            ('app.routes.management_api.core_api', self.beam),
            ('app.services.management_pg_group_candidate.pg_group_candidate', self.pg),
            ('app.services.management_pg_group_candidate._candidate_enabled', lambda: True),
            ('app.services.management_pg_group_test_session_verifier.verify_pg_test_session', lambda token: self.identity),
            ('app.services.session_security.valid_csrf', lambda: True),
        ):
            ctx = patch(target, new=value)
            ctx.start()
            self.addCleanup(ctx.stop)
        self.client.set_cookie('core_session', 'pg.test-token')
        self.client.set_cookie('core_csrf', 'csrf-token')

    def req(self, case, remote='127.0.0.1'):
        method, url, body, _, _, _ = case
        return self.client.open(url, method=method, json=body,
            base_url='http://localhost:5011',
            headers={'Origin': 'http://localhost:5011', 'X-CSRF-Token': 'csrf-token'},
            environ_overrides={'REMOTE_ADDR': remote})

    def test_beam_default_all_five(self):
        # Default must reach BEAM even if a PG prefixed cookie exists.
        with patch.dict(os.environ, {'CORE_C1_GROUP_CANDIDATE': '',
                                     'CORE_IDENTITY_PG_MANAGEMENT_READ_PROVIDER': ''}):
            for case in CASES:
                with self.subTest(endpoint=case[3]):
                    result = self.req(case)
                    self.assertEqual(result.status_code, case[4], result.get_json())
                    self.assertTrue(result.get_json()['success'])
        self.assertEqual([x[0] for x in self.beam.calls], [x[3] for x in CASES])
        self.assertEqual(self.pg.calls, [])

    def test_pg_opt_in_all_five_from_verified_identity(self):
        with patch.dict(os.environ, {'CORE_C1_GROUP_CANDIDATE': 'YES_LOCAL_TEST_ONLY',
                                     'CORE_IDENTITY_PG_MANAGEMENT_READ_PROVIDER': ''}):
            for case in CASES:
                with self.subTest(endpoint=case[3]):
                    result = self.req(case)
                    self.assertEqual(result.status_code, case[4], result.get_json())
                    self.assertTrue(result.get_json()['success'])
        self.assertEqual(self.beam.calls, [])
        self.assertEqual([x[0] for x in self.pg.calls], [x[3] for x in CASES])
        for _, kwargs in self.pg.calls:
            self.assertEqual(kwargs['actor_id'], ACTOR)
            self.assertEqual(kwargs['session_id'], SESSION)

    def test_pg_denied_does_not_fallback_to_beam(self):
        self.pg.failure = GroupCandidateDenied('GROUP_MANAGEMENT_WRITE_DENIED')
        with patch.dict(os.environ, {'CORE_C1_GROUP_CANDIDATE': 'YES_LOCAL_TEST_ONLY'}):
            result = self.req(CASES[0])
        self.assertEqual(result.status_code, 403, result.get_json())
        self.assertEqual(result.get_json()['code'], 'GROUP_MANAGEMENT_WRITE_DENIED')
        self.assertEqual(self.beam.calls, [])

    def test_pg_invalid_db_never_reaches_provider(self):
        self.identity = dict(self.identity, database='coreanalytics')
        with patch.dict(os.environ, {'CORE_C1_GROUP_CANDIDATE': 'YES_LOCAL_TEST_ONLY'}):
            result = self.req(CASES[0])
        self.assertEqual(result.status_code, 401, result.get_json())
        self.assertEqual(self.pg.calls, [])
        self.assertEqual(self.beam.calls, [])

    def test_pg_beam_cookie_denied(self):
        self.client.set_cookie('core_session', 'beam-cookie')
        with patch.dict(os.environ, {'CORE_C1_GROUP_CANDIDATE': 'YES_LOCAL_TEST_ONLY'}):
            result = self.req(CASES[0])
        self.assertEqual(result.status_code, 401, result.get_json())
        self.assertEqual(self.pg.calls, [])
        self.assertEqual(self.beam.calls, [])

    def test_pg_remote_denied(self):
        with patch.dict(os.environ, {'CORE_C1_GROUP_CANDIDATE': 'YES_LOCAL_TEST_ONLY'}):
            result = self.req(CASES[0], remote='10.10.10.10')
        self.assertEqual(result.status_code, 403, result.get_json())
        self.assertEqual(self.pg.calls, [])
        self.assertEqual(self.beam.calls, [])

    def test_pg_csrf_denied(self):
        with patch.dict(os.environ, {'CORE_C1_GROUP_CANDIDATE': 'YES_LOCAL_TEST_ONLY'}), \
             patch('app.services.session_security.valid_csrf', return_value=False):
            result = self.req(CASES[0])
        self.assertEqual(result.status_code, 403, result.get_json())
        self.assertEqual(result.get_json()['code'], 'C1_GROUP_CSRF_DENIED')
        self.assertEqual(self.pg.calls, [])
        self.assertEqual(self.beam.calls, [])

    def test_pg_misconfigured_never_falls_back(self):
        with patch.dict(os.environ, {'CORE_C1_GROUP_CANDIDATE': 'YES_LOCAL_TEST_ONLY'}), \
             patch('app.services.management_pg_group_candidate._candidate_enabled', return_value=False):
            result = self.req(CASES[0])
        self.assertEqual(result.status_code, 503, result.get_json())
        self.assertEqual(result.get_json()['code'], 'C1_GROUP_CANDIDATE_DISABLED')
        self.assertEqual(self.pg.calls, [])
        self.assertEqual(self.beam.calls, [])

    def test_pg_adapter_error_is_503_not_beam(self):
        self.pg.failure = RuntimeError('DB password should never leak in response')
        with patch.dict(os.environ, {'CORE_C1_GROUP_CANDIDATE': 'YES_LOCAL_TEST_ONLY'}):
            result = self.req(CASES[0])
        self.assertEqual(result.status_code, 503, result.get_json())
        self.assertEqual(result.get_json()['code'], 'PG_GROUP_WRITE_UNAVAILABLE')
        self.assertNotIn('password', str(result.get_json()).lower())
        self.assertEqual(self.beam.calls, [])


    def test_pg_old_database_identity_denied(self):
        self.identity = dict(self.identity, database='coreanalytics_c1_test')
        with patch.dict(os.environ, {'CORE_C1_GROUP_CANDIDATE': 'YES_LOCAL_TEST_ONLY'}):
            result = self.req(CASES[0])
        self.assertEqual(result.status_code, 401, result.get_json())
        self.assertEqual(self.pg.calls, [])
        self.assertEqual(self.beam.calls, [])

    def test_pg_missing_session_cookie_denied(self):
        self.client.delete_cookie('core_session')
        with patch.dict(os.environ, {'CORE_C1_GROUP_CANDIDATE': 'YES_LOCAL_TEST_ONLY'}):
            result = self.req(CASES[0])
        self.assertEqual(result.status_code, 401, result.get_json())
        self.assertEqual(self.pg.calls, [])
        self.assertEqual(self.beam.calls, [])

    def test_pg_unavailable_verifier_denied(self):
        with patch.dict(os.environ, {'CORE_C1_GROUP_CANDIDATE': 'YES_LOCAL_TEST_ONLY'}), \
             patch('app.services.management_pg_group_test_session_verifier.verify_pg_test_session',
                   side_effect=RuntimeError('hidden connection secret')):
            result = self.req(CASES[0])
        self.assertEqual(result.status_code, 503, result.get_json())
        self.assertNotIn('secret', str(result.get_json()).lower())
        self.assertEqual(self.pg.calls, [])
        self.assertEqual(self.beam.calls, [])

    def test_pg_untrusted_body_actor_is_not_used(self):
        case = ('POST', '/api/management/groups', {
            'group_name': 'C1 Test', 'actor_id': GROUP, 'session_id': GROUP,
        }, 'create_group', 201, 'GROUP_CREATED')
        with patch.dict(os.environ, {'CORE_C1_GROUP_CANDIDATE': 'YES_LOCAL_TEST_ONLY'}):
            result = self.req(case)
        self.assertEqual(result.status_code, 201, result.get_json())
        self.assertEqual(self.beam.calls, [])
        self.assertEqual(len(self.pg.calls), 1)
        self.assertEqual(self.pg.calls[0][1]['actor_id'], ACTOR)
        self.assertEqual(self.pg.calls[0][1]['session_id'], SESSION)

    def test_pg_wrong_http_host_denied(self):
        with patch.dict(os.environ, {'CORE_C1_GROUP_CANDIDATE': 'YES_LOCAL_TEST_ONLY'}):
            result = self.client.open('/api/management/groups', method='POST',
                json={'group_name': 'C1 Test'}, base_url='http://untrusted.example:5011',
                headers={'Origin': 'http://untrusted.example:5011', 'X-CSRF-Token': 'csrf-token'},
                environ_overrides={'REMOTE_ADDR': '127.0.0.1'})
        self.assertEqual(result.status_code, 403, result.get_json())
        self.assertEqual(self.beam.calls, [])
        self.assertEqual(self.pg.calls, [])

    def test_pg_invalid_verifier_identity_denied(self):
        with patch.dict(os.environ, {'CORE_C1_GROUP_CANDIDATE': 'YES_LOCAL_TEST_ONLY'}), \
             patch('app.services.management_pg_group_test_session_verifier.verify_pg_test_session', return_value=None):
            result = self.req(CASES[0])
        self.assertEqual(result.status_code, 401, result.get_json())
        self.assertEqual(self.pg.calls, [])
        self.assertEqual(self.beam.calls, [])


if __name__ == '__main__':
    unittest.main()
