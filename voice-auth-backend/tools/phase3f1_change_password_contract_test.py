"""Non-destructive contract checks for PG Change Password preview. No DB writes."""
import ast
import pathlib
import unittest

ROOT = pathlib.Path(__file__).resolve().parents[1]


def method_body(path, name, cls=None):
    module = ast.parse((ROOT / path).read_text(encoding='utf-8'))
    nodes = module.body
    if cls:
        nodes = next(x for x in nodes if isinstance(x, ast.ClassDef) and x.name == cls).body
    return next(x for x in nodes if isinstance(x, ast.FunctionDef) and x.name == name)


class Phase3F1Contract(unittest.TestCase):
    def test_route_requires_separate_optin(self):
        node = method_body('app/services/auth_api.py', 'password_change')
        constants = [x.value for x in ast.walk(node) if isinstance(x, ast.Constant) and isinstance(x.value, str)]
        self.assertIn('CORE_IDENTITY_PG_CHANGE_PASSWORD_ENABLED', constants)
        self.assertIn('YES_LOCAL_ONLY', constants)
        self.assertIn('PG_PASSWORD_CHANGE_DISABLED', constants)

    def test_route_binds_to_session_and_csrf(self):
        node = method_body('app/services/auth_api.py', 'password_change')
        calls = [x.func.id for x in ast.walk(node) if isinstance(x, ast.Call) and isinstance(x.func, ast.Name)]
        self.assertIn('current_session', calls)
        self.assertIn('valid_csrf', calls)
        self.assertIn('clear_session', calls)
        constants = [x.value for x in ast.walk(node) if isinstance(x, ast.Constant)]
        self.assertIn('SESSION_USER_MISMATCH', constants)

    def test_service_uses_pg_backend_cas(self):
        node = method_body('app/services/auth_service.py', 'change_password')
        src = ast.unparse(node)
        self.assertIn('backend.get_user_auth', src)
        self.assertIn('expected_password_hash=', src)
        self.assertIn('verify_password(current_password, password_hash)', src)

    def test_repository_is_transactional(self):
        node = method_body('app/services/identity_pg_repository.py', 'change_user_password', 'IdentityPgRepository')
        src = ast.unparse(node)
        self.assertIn('password_hash=%s', src)
        self.assertIn('revoked_reason=', src)
        self.assertIn('PASSWORD_CHANGED', src)
        self.assertIn('_connect(write=True)', src)

    def test_reset_endpoints_require_separate_gate(self):
        node = method_body('app/services/auth_api.py', '_guard_unported_pg_identity_routes')
        names = {x.value for x in ast.walk(node) if isinstance(x, ast.Constant) and isinstance(x.value, str)}
        self.assertIn('auth.password_change', names)
        for name in ('auth.forgot_password_request', 'auth.forgot_password_verify', 'auth.forgot_password_reset'):
            self.assertIn(name, names)
        self.assertIn('PG_PASSWORD_RESET_DISABLED', names)


if __name__ == '__main__':
    unittest.main(verbosity=2)
