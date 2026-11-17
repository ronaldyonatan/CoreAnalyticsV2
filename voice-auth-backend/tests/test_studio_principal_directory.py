import unittest
from unittest.mock import patch
from flask import Flask
from app.routes import studio_object_access_api as api
from app.clients.core_api_client import core_api
from app.services.studio_object_access import AccessError

ACTOR = '11111111-1111-4111-8111-111111111111'
DATASET = '22222222-2222-4222-8222-222222222222'


class PrincipalDirectoryTests(unittest.TestCase):
    def setUp(self):
        app = Flask(__name__); app.register_blueprint(api.studio_object_access_bp)
        self.client = app.test_client()
        self.path = f'/api/studio/object-access/DATASET/{DATASET}/directory'

    def test_group_names_are_owner_checked_paginated_and_minimal(self):
        rows = [{'group_id': ACTOR, 'group_name': 'Menteng', 'group_code': 'M', 'is_active': True, 'private': 'hidden'},
                {'group_id': DATASET, 'group_name': 'Inactive', 'is_active': False}]
        with patch.object(api, '_principal', return_value=ACTOR), patch.object(api, '_assert_owner') as owner, \
             patch.object(core_api, 'list_groups', return_value={'data': rows}) as lookup:
            response = self.client.get(self.path + '?principal_type=GROUP&search=Menteng&page=2')
        self.assertEqual(response.status_code, 200)
        owner.assert_called_once()
        lookup.assert_called_once_with(page=2, page_size=30, search='Menteng', status='active')
        self.assertEqual(response.json['data'], [{'group_id': ACTOR, 'display_name': 'Menteng', 'group_code': 'M'}])
        self.assertEqual(response.headers['Cache-Control'], 'no-store')

    def test_non_owner_cannot_enumerate_groups(self):
        with patch.object(api, '_principal', return_value=ACTOR), \
             patch.object(api, '_assert_owner', side_effect=AccessError('OWNER_REQUIRED', 403)), \
             patch.object(core_api, 'list_groups') as lookup:
            response = self.client.get(self.path + '?principal_type=GROUP')
        self.assertEqual(response.status_code, 403); lookup.assert_not_called()

    def test_existing_sharing_user_directory_remains_compatible(self):
        rows = [{'user_id': ACTOR, 'username': 'ana', 'display_name': 'Ana', 'is_active': True, 'email': 'private'},
                {'user_id': DATASET, 'username': 'locked', 'is_active': True, 'is_locked': True}]
        with patch.object(api, '_principal', return_value=ACTOR), patch.object(api, '_assert_owner'), \
             patch.object(core_api, 'list_users', return_value={'data': rows}) as lookup:
            response = self.client.get(self.path + '?search=Ana')
        self.assertEqual(response.status_code, 200)
        lookup.assert_called_once_with(page=1, page_size=30, search='Ana', status='active')
        self.assertEqual(response.json['data'], [{'user_id': ACTOR, 'username': 'ana', 'display_name': 'Ana'}])

    def test_invalid_kind_or_page_does_not_query_directory(self):
        with patch.object(api, '_principal', return_value=ACTOR), patch.object(api, '_assert_owner'), \
             patch.object(core_api, 'list_groups') as lookup:
            for query in ('principal_type=OTHER', 'page=0', 'page=-1', 'page=10001', 'page=abc'):
                with self.subTest(query=query):
                    self.assertEqual(self.client.get(self.path + '?' + query).status_code, 400)
        lookup.assert_not_called()
