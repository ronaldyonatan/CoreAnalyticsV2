import os
import unittest
from unittest.mock import patch
from cryptography.fernet import Fernet
from flask import Flask
from app.clients.core_api_client import CoreApiError
from app.services import studio_connections as service
from app.routes import studio_connections_api as api


class ConnectionMetadataErrorTests(unittest.TestCase):
    def test_known_policy_rejection_does_not_expose_backend_payload(self):
        with self.assertRaises(service.ConnectionMetadataError) as error:
            service._success({'success': False, 'code': 'INTEGRATION_CONNECTION_INVALID', 'detail': 'private-api-key'}, 'STUDIO_CONNECTION_CREATED')
        self.assertEqual(str(error.exception), 'TYPESENSE_METADATA_POLICY_MISMATCH')
        self.assertEqual(error.exception.status, 409)

    def test_unknown_sql_details_are_never_sent_to_browser(self):
        with self.assertRaises(service.ConnectionMetadataError) as error:
            service._success({'success': False, 'message': 'private-api-key database trace'}, 'STUDIO_CONNECTION_CREATED')
        self.assertEqual(str(error.exception), 'METADATA_UNAVAILABLE')

    def test_http_sql_error_is_classified_without_raw_content(self):
        with patch.dict(os.environ, {'STUDIO_FERNET_KEY': Fernet.generate_key().decode()}), \
             patch.object(service.core_api, 'create_studio_connection', side_effect=CoreApiError("BEAM API 500: Invalid column name 'private-api-key'")):
            with self.assertRaises(service.ConnectionMetadataError) as error:
                service.create_connection('actor', {'password': 'private-api-key'})
        self.assertEqual(str(error.exception), 'STUDIO_CONNECTION_SCHEMA_MISMATCH')

    def test_duplicate_constraint_has_actionable_code(self):
        error = service._metadata_failure('Violation of UNIQUE KEY constraint UQ_studio_connection_name; duplicate value private-name')
        self.assertEqual(str(error), 'STUDIO_CONNECTION_DUPLICATE')
        self.assertEqual(error.status, 409)

    def test_create_route_returns_fixed_metadata_code(self):
        app = Flask(__name__)
        app.register_blueprint(api.studio_connections_bp)
        with patch.object(api, '_principal', return_value='actor'), patch.object(api, '_mutating'), \
             patch.object(api, '_body', return_value={'connector_type': 'typesense'}), \
             patch.object(api, '_target'), patch.object(api, 'resolve'), \
             patch.object(api.store, 'create_connection', side_effect=service.ConnectionMetadataError('STUDIO_CONNECTION_SCHEMA_MISMATCH')):
            response = app.test_client().post('/api/studio/connections', json={})
        self.assertEqual(response.status_code, 503)
        self.assertEqual(response.json, {'success': False, 'code': 'STUDIO_CONNECTION_SCHEMA_MISMATCH'})
