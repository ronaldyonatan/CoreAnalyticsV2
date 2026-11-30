"""C1-B offline security/control-flow tests; no Flask application import or DB calls."""
import ast
import json
import os
import sys
import types
from pathlib import Path
from unittest.mock import patch

root = Path(__file__).resolve().parents[1]
source = (root/'app/routes/management_api.py').read_text()
module = ast.parse(source)
names = ('_guard_pg_management', '_c1_http_guard')
funcs = [n for n in module.body if isinstance(n, ast.FunctionDef) and n.name in names]
assert len(funcs) == 2
for fn in funcs:
    fn.decorator_list = []

for key in ('app', 'app.services', 'app.services.session_security',
            'app.services.identity_pg_repository',
            'app.services.management_pg_write_repository'):
    sys.modules.setdefault(key, types.ModuleType(key))
state = {'session': {'user_id': '11111111-1111-1111-1111-111111111111'},
         'menus': [{'menu_code': 'USER_MANAGEMENT'}], 'c1_enabled': False}
sys.modules['app.services.session_security'].current_session = lambda: state['session']
sys.modules['app.services.identity_pg_repository'].identity_pg = types.SimpleNamespace(
    get_user_access=lambda user_id: {'data': [{'success': True, 'menus_json': json.dumps(state['menus'])}]}
)
sys.modules['app.services.management_pg_write_repository'].c1_write_enabled = lambda: state['c1_enabled']
req = types.SimpleNamespace(
    method='PATCH', endpoint='management.update_user_profile',
    cookies={'core_session': 'pg.synthetic'}, host='127.0.0.1:5011',
    remote_addr='127.0.0.1', headers={'Origin': 'http://127.0.0.1:5011', 'X-CA-C1-CSRF': 'x'*40},
)
g = types.SimpleNamespace()
ctx = dict(os=os, json=json, hmac=__import__('hmac'), request=req, g=g,
           jsonify=lambda obj: obj, _data_rows=lambda response: response['data'],
           pg_management_reads_enabled=lambda: True,
           _MANAGEMENT_PG_READ_PERMISSIONS={
               'management.list_users': 'USER_MANAGEMENT',
               'management.list_groups': 'GROUP_MANAGEMENT'},
           _C1_ENDPOINTS={'management.update_user_profile', 'management.set_user_status', 'management.unlock_user'})
exec(compile(ast.fix_missing_locations(ast.Module(body=funcs, type_ignores=[])), '<guards>', 'exec'), ctx)

def check(expected, description):
    resp = ctx['_guard_pg_management']()
    actual = (200, None) if resp is None else (resp[1], resp[0]['code'])
    assert actual == expected, (description, actual, expected)
    print('PASS:', description)

with patch.dict(os.environ, {'CORE_IDENTITY_PG_MANAGEMENT_READ_PROVIDER': 'postgres',
                             'CORE_IDENTITY_PG_MANAGEMENT_C1_CSRF_SECRET': 'x'*40}):
    check((503, 'PG_MANAGEMENT_WRITE_DISABLED'), 'C1 flag off denies write')
    state['c1_enabled'] = True
    check((200, None), 'C1 authorized origin and CSRF accepted')
    assert g.pg_c1_actor_id == state['session']['user_id']
    state['menus'] = []
    check((403, 'MANAGEMENT_ACCESS_DENIED'), 'C1 missing RBAC denied')
    state['menus'] = [{'menu_code': 'USER_MANAGEMENT'}]
    req.headers = {'Origin': 'http://evil.example', 'X-CA-C1-CSRF': 'x'*40}
    check((403, 'PG_C1_ORIGIN_DENIED'), 'cross origin denied')
    req.headers = {'Origin': 'http://127.0.0.1:5011', 'X-CA-C1-CSRF': 'bad'}
    check((403, 'PG_C1_CSRF_DENIED'), 'missing or incorrect CSRF denied')
    req.headers = {'Origin': 'http://127.0.0.1:5011', 'X-CA-C1-CSRF': 'x'*40}
    req.endpoint = 'management.save_user_groups'
    req.method = 'PUT'
    check((503, 'PG_MANAGEMENT_WRITE_DISABLED'), 'unported mutation remains blocked')
    req.endpoint = 'management.update_user_profile'
    req.method = 'PATCH'
    req.host = 'localhost:5011'
    check((403, 'PG_C1_LOCAL_ONLY'), 'noncanonical host denied')

# No repo method or HTTP request is executed; no mutation can occur.
for name in ('update_user_profile', 'set_user_status', 'unlock_user'):
    assert f"def {name}(" in source
assert "_c1_call('update_user_profile'" in source
assert "_c1_call('set_user_active'" in source
assert "_c1_call('unlock_user'" in source
print('C1-B OFFLINE RESULT: PASS (no database writes or live HTTP)')
