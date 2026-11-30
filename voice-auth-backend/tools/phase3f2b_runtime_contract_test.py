"""Offline checks only: no PostgreSQL access and no SMTP delivery."""
import ast
from pathlib import Path
import unittest

ROOT = Path(__file__).resolve().parents[1]
API = (ROOT / 'app/services/auth_api.py').read_text()
SERVICE = (ROOT / 'app/services/auth_service.py').read_text()
REPO = (ROOT / 'app/services/identity_pg_repository.py').read_text()
PROVIDER = (ROOT / 'app/services/identity_provider.py').read_text()

class RuntimeContract(unittest.TestCase):
    def test_pg_reset_gate(self):
        self.assertIn('def pg_reset_enabled()', PROVIDER)
        self.assertIn('YES_LOCAL_ONLY', PROVIDER)
        self.assertIn('PG_PASSWORD_RESET_DISABLED', API)

    def test_three_routes_explicitly_gated(self):
        tree = ast.parse(API)
        guard = next(n for n in ast.walk(tree) if isinstance(n, ast.FunctionDef) and n.name == '_guard_unported_pg_identity_routes')
        src = ast.unparse(guard)
        for route in ('auth.forgot_password_request','auth.forgot_password_verify','auth.forgot_password_reset'):
            self.assertIn(route, src)

    def test_service_switches_backend_for_all_reset_methods(self):
        part = SERVICE[SERVICE.index('def request_password_reset('):]
        for name in ('lookup_password_reset','issue_password_reset','revoke_password_reset','verify_password_reset','apply_password_reset'):
            self.assertIn(f'password_backend().{name}(', part)
            self.assertNotIn(f'core_api.{name}(', part)

    def test_only_test_account_can_receive_pg_otp(self):
        self.assertIn('ca_phase3f_test', SERVICE)
        self.assertIn('pg_password_enabled()', SERVICE)

    def test_only_test_account_can_consume_pg_token(self):
        start = REPO.index('def apply_password_reset(')
        self.assertIn("u.username='ca_phase3f_test'", REPO[start:])

if __name__ == '__main__':
    unittest.main(verbosity=2)
