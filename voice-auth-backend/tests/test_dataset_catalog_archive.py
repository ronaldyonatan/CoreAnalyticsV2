import os
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch
from flask import Flask
from app.routes import studio_datasets_api as api
from app.services import studio_dataset_catalog_state as state
from app.services.studio_object_access import AccessError

ACTOR = '00000000-0000-0000-0000-000000000001'
DATASET = '00000000-0000-0000-0000-000000000002'


class CatalogArchiveTests(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        env = patch.dict(os.environ, {'STUDIO_DATASET_CATALOG_STATE_PATH': str(Path(directory.name)/'catalog.sqlite3'), 'STUDIO_DATASET_ROW_ACCESS_ENABLED': 'false'})
        env.start()
        self.addCleanup(env.stop)
        app = Flask(__name__)
        app.register_blueprint(api.studio_datasets_bp)
        self.client = app.test_client()
        self.url = '/api/studio/datasets/'+DATASET+'/archive'

    def test_archive_is_durable_idempotent_and_owner_checked(self):
        self.assertEqual(state.archived_ids(), set())
        with patch('app.services.studio_object_access.require_access') as access:
            state.archive(ACTOR, DATASET)
            state.archive(ACTOR, DATASET)
            access.assert_called_with(ACTOR, 'DATASET', DATASET, 'delete')
        self.assertEqual(state.archived_ids(), {DATASET})

    def test_denied_owner_check_writes_nothing(self):
        with patch('app.services.studio_object_access.require_access', side_effect=AccessError('OBJECT_ACCESS_DENIED', 403)):
            with self.assertRaises(AccessError):
                state.archive(ACTOR, DATASET)
        self.assertFalse(state._path().exists())

    def test_auth_csrf_and_confirmation_before_archive(self):
        with patch.object(api, '_principal', side_effect=PermissionError('AUTH_REQUIRED')), patch.object(state, 'archive') as archive:
            self.assertEqual(self.client.post(self.url, json={'confirmation': 'ARCHIVE'}).status_code, 401)
            archive.assert_not_called()
        with patch.object(api, '_principal', return_value=ACTOR), patch.object(api, '_mutating', side_effect=PermissionError('CSRF_ORIGIN_REJECTED')), patch.object(state, 'archive') as archive:
            self.assertEqual(self.client.post(self.url, json={'confirmation': 'ARCHIVE'}).status_code, 403)
            archive.assert_not_called()
        with patch.object(api, '_principal', return_value=ACTOR), patch.object(api, '_mutating'), patch.object(state, 'archive') as archive:
            self.assertEqual(self.client.post(self.url, json={'confirmation': 'DELETE'}).status_code, 400)
            archive.assert_not_called()

    def test_archive_only_filters_catalog_leaving_original_metadata_unchanged(self):
        original = [{'dataset_id': DATASET, 'dataset_name': 'Typesense', 'access_mode': 'DIRECT'}]
        with patch('app.services.studio_object_access.require_access'):
            state.archive(ACTOR, DATASET)
        with patch.object(api, '_principal', return_value=ACTOR), patch.object(api.core_api, '_post_mode', return_value={'data': original}), patch.object(api, '_visible_datasets', side_effect=lambda user, rows: rows), patch('app.services.studio_stored_preview.enrich_catalog', side_effect=lambda user, rows: rows):
            result = self.client.get('/api/studio/datasets')
        self.assertEqual(result.status_code, 200)
        self.assertEqual(result.json['data'], [])
        self.assertEqual(original[0]['dataset_id'], DATASET)

    def test_post_rechecks_owner_and_never_invokes_metadata_mutation(self):
        with patch.object(api, '_principal', return_value=ACTOR), patch.object(api, '_mutating'), patch('app.services.studio_object_access.require_access') as access, patch.object(api.core_api, '_post_mode') as rpc:
            response = self.client.post(self.url, json={'confirmation': 'ARCHIVE'})
            self.assertEqual(response.status_code, 200)
            access.assert_called_with(ACTOR, 'DATASET', DATASET, 'delete')
            rpc.assert_not_called()

    def test_capability_allows_owner_and_preserves_denial_or_outage(self):
        with patch.object(api, '_principal', return_value=ACTOR), patch('app.services.studio_object_access.require_access') as access:
            response = self.client.get(self.url)
            self.assertEqual(response.status_code, 200)
            self.assertEqual(response.json['data'], {'allowed': True})
            access.assert_called_with(ACTOR, 'DATASET', unittest.mock.ANY, 'delete')
        for code, status in [('OBJECT_ACCESS_DENIED', 403), ('BEAM_OWNERSHIP_UNAVAILABLE', 503)]:
            with patch.object(api, '_principal', return_value=ACTOR), patch('app.services.studio_object_access.require_access', side_effect=AccessError(code, status)):
                response = self.client.get(self.url)
                self.assertEqual(response.status_code, status)
                self.assertEqual(response.json['code'], code)


if __name__ == '__main__':
    unittest.main()
