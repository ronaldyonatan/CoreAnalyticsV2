"""Offline test for C1 READ route patcher on actual archived baseline source."""
import ast
import importlib.util
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
SPEC = importlib.util.spec_from_file_location('group_read_patcher', ROOT/'tools/apply_c1_group_read_route_patch.py')
mod = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(mod)


class PatchTest(unittest.TestCase):
    def sample(self):
        return '''from flask import Blueprint, jsonify, request, g
management_bp=Blueprint('management',__name__)
# C1 GROUP ROUTING TEST ONLY BEGIN
_C1_GROUP_ROUTE_ENDPOINTS = frozenset({
    'management.save_group_menus',
})
def _c1_group_test_requested():
    return (os.getenv('CORE_C1_GROUP_CANDIDATE') == 'YES_LOCAL_TEST_ONLY'
            and request.method in ('POST', 'PUT', 'PATCH')
            and request.endpoint in _C1_GROUP_ROUTE_ENDPOINTS)
def _c1_group_test_guard():
    if not valid_csrf():
        return jsonify({'success': False, 'code': 'C1_GROUP_CSRF_DENIED'}), 403
    g.c1_group_test_session_id = identity['session_id']
    return None
# C1 GROUP ROUTING TEST ONLY END

def _management_read_client():
    return 'legacy'
def list_groups():
    try:
        return _management_read_client().list_groups(page=1)
    except Exception as exc:
        raise
def get_group():
    try:
        return _management_read_client().get_group('x')
    except Exception as exc:
        raise
def get_group_menus():
    try:
        return _management_read_client().get_group_menus('x')
    except Exception as exc:
        raise
'''

    def test_three_calls_and_guard(self):
        new = mod.patch(self.sample())
        ast.parse(new)
        self.assertEqual(new.count('_c1_group_read_client().'),3)
        self.assertIn("request.method != 'GET' and not valid_csrf()",new)
        self.assertIn('can_read_group_management',new)
        self.assertIn("'management.list_groups'",new)

    def test_idempotence_rejected(self):
        with self.assertRaisesRegex(ValueError, 'already installed'):
            mod.patch(mod.patch(self.sample()))

    def test_missing_route_rejected(self):
        with self.assertRaisesRegex(ValueError, 'Missing Group GET route'):
            mod.patch(self.sample().replace('def get_group_menus():','def other():'))

    def test_missing_guard_rejected(self):
        with self.assertRaisesRegex(ValueError, 'CSRF gate'):
            mod.patch(self.sample().replace('if not valid_csrf():','if True:'))

if __name__ == '__main__': unittest.main()
