"""Flask regression for C1 native Group GET endpoints (mock DB/BEAM)."""
import os
import unittest
from unittest.mock import patch
from flask import Flask

from app.routes import management_api as mod

GID = '33333333-3333-4333-8333-333333333333'
UID = '11111111-1111-4111-8111-111111111111'
SID = '22222222-2222-4222-8222-222222222222'
CASES = (
    ('/api/management/groups', 'list_groups'),
    ('/api/management/groups/'+GID, 'get_group'),
    ('/api/management/groups/'+GID+'/menus', 'get_group_menus'),
)

class Provider:
    def __init__(self): self.calls=[]
    def list_groups(self, **kwargs):
        self.calls.append('list_groups')
        return {'data':[dict(group_id=GID, group_code='C1', group_name='C1',
            description='', is_active=True, user_count=1, menu_count=0,
            created_at=None, updated_at=None, page=1, page_size=20,
            total_items=1, total_pages=1, summary_total_groups=1,
            summary_active_groups=1, summary_inactive_groups=0)]}
    def get_group(self, gid):
        self.calls.append('get_group')
        return {'data':[dict(group_id=gid, group_code='C1', group_name='C1',
            description='', is_active=True, user_count=1, menu_count=0,
            created_at=None, updated_at=None)]}
    def get_group_menus(self, gid):
        self.calls.append('get_group_menus')
        return {'data':[dict(group_id=gid, group_code='C1', group_name='C1',
            menu_id=GID, menu_code='GROUP_MANAGEMENT', menu_name='Group Management',
            parent_menu_id=None, parent_menu_code=None, parent_menu_name=None,
            route_key='group_management', icon_key=None, sort_order=1, can_view=True)]}

class ReadRouteTest(unittest.TestCase):
    def setUp(self):
        database = patch.dict(os.environ, {"CORE_C1_GROUP_PG_DATABASE": "coreanalytics_c1_test"})
        database.start()
        self.addCleanup(database.stop)
        if not hasattr(mod, '_c1_group_read_client'):
            self.fail('C1 Group READ patch not yet installed')
        app=Flask(__name__)
        app.config['TESTING']=True
        app.register_blueprint(mod.management_bp)
        self.client=app.test_client()
        self.beam=Provider()
        self.pg=Provider()
        self.allowed=True
        self.identity={'database':'coreanalytics_c1_test', 'user_id':UID, 'session_id':SID}
        patches=[
            patch('app.routes.management_api.core_api', new=self.beam),
            patch('app.services.management_pg_group_candidate._candidate_enabled', return_value=True),
            patch('app.services.management_pg_group_test_session_verifier.verify_pg_test_session', side_effect=lambda cookie:self.identity),
            patch('app.services.management_pg_group_read_candidate.can_read_group_management', side_effect=lambda a,s:self.allowed),
            patch('app.services.management_pg_group_read_candidate.GroupPgReadCandidate', side_effect=lambda a,s:self.pg),
        ]
        for p in patches:
            p.start();self.addCleanup(p.stop)
        self.client.set_cookie('core_session','pg.'+'x'*48)

    def get(self, path, remote='127.0.0.1'):
        return self.client.get(path, base_url='http://localhost:5011', environ_overrides={'REMOTE_ADDR':remote})

    def test_default_beam_all_three(self):
        with patch.dict(os.environ, {'CORE_C1_GROUP_CANDIDATE':'', 'CORE_IDENTITY_PG_MANAGEMENT_READ_PROVIDER':''}):
            for path,method in CASES:
                resp=self.get(path)
                self.assertEqual(resp.status_code,200,(method,resp.get_json()))
        self.assertEqual(self.beam.calls,[x[1] for x in CASES]); self.assertEqual(self.pg.calls,[])

    def test_optin_pg_all_three(self):
        with patch.dict(os.environ, {'CORE_C1_GROUP_CANDIDATE':'YES_LOCAL_TEST_ONLY', 'CORE_IDENTITY_PG_MANAGEMENT_READ_PROVIDER':''}):
            for path,method in CASES:
                resp=self.get(path)
                self.assertEqual(resp.status_code,200,(method,resp.get_json()))
        self.assertEqual(self.pg.calls,[x[1] for x in CASES]); self.assertEqual(self.beam.calls,[])

    def test_permission_denied_without_beam(self):
        self.allowed=False
        with patch.dict(os.environ, {'CORE_C1_GROUP_CANDIDATE':'YES_LOCAL_TEST_ONLY'}):
            r=self.get(CASES[0][0])
        self.assertEqual(r.status_code,403,r.get_json())
        self.assertEqual(self.beam.calls,[]);self.assertEqual(self.pg.calls,[])

    def test_mismatched_database_denied(self):
        self.identity=dict(self.identity,database='coreanalytics')
        with patch.dict(os.environ, {'CORE_C1_GROUP_CANDIDATE':'YES_LOCAL_TEST_ONLY'}):
            r=self.get(CASES[0][0])
        self.assertEqual(r.status_code,401,r.get_json())
        self.assertEqual(self.beam.calls,[])

    def test_remote_denied(self):
        with patch.dict(os.environ, {'CORE_C1_GROUP_CANDIDATE':'YES_LOCAL_TEST_ONLY'}):
            r=self.get(CASES[0][0],remote='10.0.0.5')
        self.assertEqual(r.status_code,403,r.get_json())
        self.assertEqual(self.beam.calls,[])

    def test_beam_cookie_denied(self):
        self.client.set_cookie('core_session','beam-cookie')
        with patch.dict(os.environ, {'CORE_C1_GROUP_CANDIDATE':'YES_LOCAL_TEST_ONLY'}):
            r=self.get(CASES[0][0])
        self.assertEqual(r.status_code,401,r.get_json())
        self.assertEqual(self.beam.calls,[])

    def test_pg_failure_does_not_leak_or_use_beam(self):
        with patch.dict(os.environ, {'CORE_C1_GROUP_CANDIDATE':'YES_LOCAL_TEST_ONLY'}), \
             patch('app.services.management_pg_group_read_candidate.can_read_group_management', side_effect=RuntimeError('secret connection error')):
            r=self.get(CASES[0][0])
        self.assertEqual(r.status_code,503,r.get_json())
        self.assertNotIn('secret', str(r.get_json()))
        self.assertEqual(self.beam.calls,[])

if __name__=='__main__':unittest.main()
