import unittest
from unittest.mock import patch

from flask import Flask
from app.routes import studio_object_access_api as api
from app.clients.core_api_client import core_api
from app.services.studio_object_access import AccessError

OWNER = '11111111-1111-4111-8111-111111111111'
SHARED = '22222222-2222-4222-8222-222222222222'
OTHER = '33333333-3333-4333-8333-333333333333'
DATASET = '44444444-4444-4444-8444-444444444444'


class PolicyDirectoryTests(unittest.TestCase):
    def setUp(self):
        app = Flask(__name__)
        app.register_blueprint(api.studio_object_access_bp)
        self.client = app.test_client()
        self.path = f'/api/studio/object-access/DATASET/{DATASET}/directory'
        self.info = {'owner_user_id': OWNER, 'shares': [
            {'principal_type': 'USER', 'principal_id': SHARED.upper()},
            {'principal_type': 'GROUP', 'principal_id': OTHER},
        ]}

    def user(self, user_id):
        return {'success': True, 'data': [{'user_id': user_id, 'is_active': True,
                'is_locked': False, 'display_name': 'Owner' if user_id == OWNER else 'Shared user'}]}

    def test_scoped_picker_only_queries_owner_and_shared_users(self):
        with patch.object(api, '_principal', return_value=OWNER), \
             patch.object(api, '_assert_owner', return_value=self.info), \
             patch.object(core_api, 'get_user', side_effect=self.user) as get_user, \
             patch.object(core_api, 'list_users') as all_users:
            result = self.client.get(self.path + '?scope=dataset_shared').get_json()
        self.assertEqual({u['user_id'] for u in result['data']}, {OWNER, SHARED})
        self.assertEqual({c.args[0] for c in get_user.call_args_list}, {OWNER, SHARED})
        all_users.assert_not_called()

    def test_search_and_active_status_apply_before_pagination(self):
        def users(user_id):
            result = self.user(user_id)
            if user_id == OWNER:
                result['data'][0]['is_locked'] = True
            return result
        with patch.object(api, '_principal', return_value=OWNER), \
             patch.object(api, '_assert_owner', return_value=self.info), \
             patch.object(core_api, 'get_user', side_effect=users):
            result = self.client.get(self.path + '?scope=dataset_shared&search=SHARED').get_json()
            next_page = self.client.get(self.path + '?scope=dataset_shared&page=2').get_json()
        self.assertEqual([u['user_id'] for u in result['data']], [SHARED])
        self.assertEqual(next_page['data'], [])

    def test_groups_and_normal_sharing_directory_remain_unrestricted(self):
        with patch.object(api, '_principal', return_value=OWNER), \
             patch.object(api, '_assert_owner', return_value=self.info), \
             patch.object(core_api, 'list_groups', return_value={'data': [
                 {'group_id': OTHER, 'is_active': True, 'group_name': 'Group'}]}), \
             patch.object(core_api, 'list_users', return_value=self.user(OTHER)):
            groups = self.client.get(self.path + '?scope=dataset_shared&principal_type=GROUP').get_json()
            users = self.client.get(self.path).get_json()
        self.assertEqual(groups['data'][0]['group_id'], OTHER)
        self.assertEqual(users['data'][0]['user_id'], OTHER)

    def test_owner_check_still_required(self):
        with patch.object(api, '_principal', return_value=OTHER), \
             patch.object(api, '_assert_owner', side_effect=AccessError('OWNER_REQUIRED', 403)), \
             patch.object(core_api, 'get_user') as get_user:
            response = self.client.get(self.path + '?scope=dataset_shared')
        self.assertEqual(response.status_code, 403)
        get_user.assert_not_called()
