import unittest
from unittest.mock import patch

from flask import Flask
from app.routes.enterprise_architecture_api import enterprise_architecture_bp, _valid_state
from app.studio_native_runtime import register_native_studio


class EnterpriseWriteFenceTests(unittest.TestCase):
    def setUp(self):
        app = Flask(__name__)
        app.register_blueprint(enterprise_architecture_bp)
        register_native_studio(app)
        self.client = app.test_client()

    def test_workspace_write_reaches_csrf_protection(self):
        with patch('app.routes.enterprise_architecture_api.valid_csrf', return_value=False):
            result = self.client.put('/api/enterprise-architecture/workspace', json={})
        self.assertEqual(result.status_code, 403)
        self.assertEqual(result.json['code'], 'EA_CSRF_INVALID')

    def test_workspace_write_requires_session(self):
        with patch('app.routes.enterprise_architecture_api.valid_csrf', return_value=True), \
             patch('app.routes.enterprise_architecture_api._session_user', return_value=None):
            result = self.client.put('/api/enterprise-architecture/workspace', json={})
        self.assertEqual(result.status_code, 401)
        self.assertEqual(result.json['code'], 'EA_SESSION_REQUIRED')

    def test_other_write_remains_blocked(self):
        result = self.client.post('/api/enterprise-architecture/workspace', json={})
        self.assertEqual(result.status_code, 423)
        self.assertEqual(result.json['code'], 'C1_MAIN_LOCAL_WRITE_FENCE')

    def test_independent_projects_are_validated_without_changing_annual_activities(self):
        state = {'plans': [], 'kpis': [], 'activities': [], 'cascade': [], 'published': [],
                 'templates': {}, 'regular': {}, 'manual': {}, 'unitRows': {}}
        self.assertTrue(_valid_state(state))
        state['independentProjects'] = [{'id': 'outside', 'roles': [], 'budget': []}]
        self.assertTrue(_valid_state(state))
        self.assertEqual(state['activities'], [])
        state['activities'] = [{'id': 'outside', 'roles': [], 'budget': []}]
        self.assertFalse(_valid_state(state))
        state['independentProjects'] = [{'id': 'another', 'roles': 'invalid', 'budget': []}]
        self.assertFalse(_valid_state(state))
