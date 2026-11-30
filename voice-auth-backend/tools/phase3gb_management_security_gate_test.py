"""Offline simulation of the actual security guard; no DB/API/BEAM calls."""
import ast
import json
from pathlib import Path
import sys
import types

ROOT = Path(__file__).resolve().parents[1]
source = (ROOT / 'app/routes/management_api.py').read_text()
tree = ast.parse(source)
fn = next(x for x in tree.body if isinstance(x, ast.FunctionDef) and x.name == '_guard_pg_management')
assert any(isinstance(d, ast.Attribute) and d.attr == 'before_request' for d in fn.decorator_list)
fn.decorator_list = []
module = ast.fix_missing_locations(ast.Module(body=[fn], type_ignores=[]))

for mod in ('app', 'app.services', 'app.services.session_security', 'app.services.identity_pg_repository'):
    sys.modules.setdefault(mod, types.ModuleType(mod))
state = {'session': None, 'menus': [], 'config_ok': True, 'provider': 'postgres'}
sys.modules['app.services.session_security'].current_session = lambda: state['session']
sys.modules['app.services.identity_pg_repository'].identity_pg = types.SimpleNamespace(
    get_user_access=lambda user_id: {'data': [{'success': True, 'menus_json': json.dumps(state['menus'])}]}
)
request = types.SimpleNamespace(method='GET', endpoint='management.list_users', cookies={})
perms = {'management.' + action: menu for action, menu in (
    ('list_users', 'USER_MANAGEMENT'), ('get_user_groups', 'USER_MANAGEMENT'),
    ('get_user_access', 'USER_MANAGEMENT'), ('list_groups', 'GROUP_MANAGEMENT'),
    ('get_group', 'GROUP_MANAGEMENT'), ('get_group_menus', 'GROUP_MANAGEMENT'))}
ctx = {'os': types.SimpleNamespace(getenv=lambda key, default='': state['provider']),
       'json': json, 'request': request, 'jsonify': lambda obj: obj,
       '_data_rows': lambda obj: obj['data'], '_MANAGEMENT_PG_READ_PERMISSIONS': perms,
       'pg_management_reads_enabled': lambda: state['config_ok']}
exec(compile(module, '<guard>', 'exec'), ctx)
def check(expected, label):
    value = ctx['_guard_pg_management']()
    observed = (value[1], value[0]['code']) if value else (200, None)
    assert observed == expected, (label, observed, expected)
    print('PASS:', label)

check((401, 'SESSION_INVALID'), 'anonymous 401')
request.cookies = {'core_session': 'legacy'}
check((401, 'SESSION_INVALID'), 'legacy cookie rejected 401')
request.cookies = {'core_session': 'pg.synthetic'}
check((401, 'SESSION_INVALID'), 'invalid session rejected 401')
state['session'] = {'user_id': 'synthetic-id'}
check((403, 'MANAGEMENT_ACCESS_DENIED'), 'no grant 403')
for endpoint, grant in perms.items():
    request.endpoint = endpoint
    state['menus'] = [{'menu_code': grant}]
    check((200, None), 'authorized ' + endpoint)
request.endpoint = 'management.list_groups'
state['menus'] = [{'menu_code': 'USER_MANAGEMENT'}]
check((403, 'MANAGEMENT_ACCESS_DENIED'), 'cross-management privilege denied')
for method, endpoint in [('POST','management.register_user'), ('PUT','management.save_group_menus'),
                         ('PATCH','management.set_user_status')]:
    request.method, request.endpoint = method, endpoint
    check((503, 'PG_MANAGEMENT_WRITE_DISABLED'), method + ' fails closed')
request.method, request.endpoint = 'GET', 'management.get_voice_profile'
check((503, 'PG_MANAGEMENT_ROUTE_NOT_MIGRATED'), 'unported GET blocked')
state['config_ok'] = False
check((503, 'PG_MANAGEMENT_CONFIG_INVALID'), 'misconfiguration fails closed')
state['provider'] = ''
check((200, None), 'legacy mode unchanged')
print('RESULT: PASS (isolated security guard; live HTTP not tested)')
