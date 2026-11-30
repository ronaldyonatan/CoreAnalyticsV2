"""Offline contract test for E6-D4C. No service calls, no DB changes."""
from pathlib import Path
import ast

path = Path(__file__).resolve().parents[1] / 'app/services/studio_object_access_pg_read.py'
src = path.read_text()
assert "JOIN ca_studio.object_admin_group ag ON ag.group_id=g.group_id" in src
assert "g.group_code='ADMIN'" not in src
assert "WHERE ug.user_id=%s::uuid AND g.is_active" in src
assert "STUDIO_OBJECT_ACCESS_PG_READ_ENABLED" in src
assert "coreanalytics_c1_test" in src
assert "'PG_OWNERSHIP_WRITE_DISABLED'" in src
module = ast.parse(src)
fn = next(node for node in module.body if isinstance(node, ast.FunctionDef) and node.name=='resolve_effective_role')
code = compile(ast.Module(body=[fn], type_ignores=[]), str(path), 'exec')
ns = {}
exec(code, ns)
resolve=ns['resolve_effective_role']
assert resolve('a','a',True,[],set())=='OWNER'
assert resolve('a','owner',True,[],set())=='ADMIN'
assert resolve('a','owner',False,[{'principal_type':'USER','principal_id':'a','access_role':'EDITOR'}],set())=='EDITOR'
assert resolve('a','owner',False,[{'principal_type':'USER','principal_id':'a','access_role':'VIEWER'}],set())=='VIEWER'
assert resolve('a','owner',False,[{'principal_type':'GROUP','principal_id':'g','access_role':'EDITOR'}],{'g'})=='EDITOR'
assert resolve('a','owner',False,[],set()) is None
print('PASS: E6-D4C offline role precedence and fail-closed contract')
