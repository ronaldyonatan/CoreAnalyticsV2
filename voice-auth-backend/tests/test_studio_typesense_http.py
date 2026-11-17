import os
import unittest
from unittest.mock import patch
from flask import Flask
from app.routes import studio_connections_api as api
from app.services.studio_dispatcher import driver_environment


class TypesenseHTTPControlTests(unittest.TestCase):
    def setUp(self):
        app = Flask(__name__)
        app.register_blueprint(api.studio_connections_bp)
        self.client = app.test_client()
        self.body = {'connector_type': 'typesense', 'connection_name': 'Trial',
                     'server_host': '172.16.20.49', 'server_port': 8108,
                     'password': 'test-key', 'encrypt_transport': False}
        self.env = {'STUDIO_TYPESENSE_ALLOWED_NETWORKS': '172.16.20.49/32',
                    'STUDIO_TYPESENSE_HTTP_ALLOWED_ENDPOINTS': '172.16.20.49:8108'}

    def test_save_accepts_explicit_internal_http_and_preserves_flag(self):
        with patch.dict(os.environ, self.env), patch.object(api, '_principal', return_value='actor'), \
             patch.object(api, '_mutating'), patch.object(api.store, 'create_connection', return_value={}) as save:
            result = self.client.post('/api/studio/connections', json=self.body)
        self.assertEqual(result.status_code, 201)
        self.assertIs(save.call_args.args[1]['encrypt_transport'], False)
        self.assertEqual(save.call_args.args[1]['login_username'], 'api-key')

    def test_other_http_endpoint_cannot_be_saved(self):
        with patch.dict(os.environ, self.env), patch.object(api, '_principal', return_value='actor'), \
             patch.object(api, '_mutating'), patch.object(api.store, 'create_connection') as save:
            result = self.client.post('/api/studio/connections', json={**self.body, 'server_port': 8109})
        self.assertEqual(result.status_code, 400)
        self.assertEqual(result.get_json()['code'], 'TYPESENSE_HTTP_NOT_ALLOWED')
        save.assert_not_called()

    def test_https_does_not_enable_certificate_bypass(self):
        with patch.object(api, '_principal', return_value='actor'), patch.object(api, '_mutating'):
            result = self.client.post('/api/studio/connections', json={**self.body, 'encrypt_transport': True, 'trust_server_certificate': True})
        self.assertEqual(result.status_code, 400)
        self.assertEqual(result.get_json()['code'], 'TYPESENSE_TRUST_CERT_UNSUPPORTED')

    def test_dispatcher_forwards_both_policies_without_unrelated_secrets(self):
        environment = {**self.env, 'UNRELATED_SECRET': 'do-not-forward'}
        self.assertEqual(driver_environment(environment), self.env)
