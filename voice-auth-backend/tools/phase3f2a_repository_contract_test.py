"""Phase 3F2A static repository contract, no DB, email, or writes."""
import ast
import pathlib
import unittest

ROOT = pathlib.Path(__file__).resolve().parents[1]
REPO = ROOT / 'app/services/identity_pg_repository.py'
API = ROOT / 'app/services/auth_api.py'

class RepositoryContract(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        tree = ast.parse(REPO.read_text())
        klass = next(n for n in tree.body if isinstance(n, ast.ClassDef) and n.name == 'IdentityPgRepository')
        cls.methods = {n.name: ast.unparse(n) for n in klass.body if isinstance(n, ast.FunctionDef)}

    def test_methods_available(self):
        for method in ('lookup_password_reset','issue_password_reset','revoke_password_reset',
                       'verify_password_reset','apply_password_reset'):
            self.assertIn(method, self.methods)

    def test_otp_issue_rate_limit_and_revoke(self):
        src = self.methods['issue_password_reset']
        for phrase in ('FOR UPDATE', 'RESET_RATE_LIMITED', 'created_at', 'revoked_at',
                       'INSERT INTO ca_identity.password_reset_token'):
            self.assertIn(phrase, src)

    def test_verify_attempt_limits_and_digest(self):
        src = self.methods['verify_password_reset']
        for phrase in ('compare_digest', 'verification_attempts', 'RESET_ATTEMPTS_EXCEEDED',
                       'verified_at', 'reset_session_hash'):
            self.assertIn(phrase, src)

    def test_reset_is_atomic_and_revokes_sessions(self):
        src = self.methods['apply_password_reset']
        for phrase in ('_connect(write=True)', 'UPDATE ca_identity.user_account',
                       'UPDATE ca_identity.password_reset_token', 'UPDATE ca_identity.user_session',
                       'PASSWORD_RESET', 'used_at', 'expires_at'):
            self.assertIn(phrase, src)

    def test_pg_routes_require_explicit_gate(self):
        src = API.read_text()
        tree = ast.parse(src)
        guard = next(n for n in ast.walk(tree) if isinstance(n, ast.FunctionDef)
                     and n.name == '_guard_unported_pg_identity_routes')
        text = ast.unparse(guard)
        for name in ('auth.forgot_password_request', 'auth.forgot_password_verify',
                     'auth.forgot_password_reset'):
            self.assertIn(name, text)
        self.assertIn('pg_reset_enabled', text)
        self.assertIn('PG_PASSWORD_RESET_DISABLED', text)

if __name__ == '__main__':
    unittest.main(verbosity=2)
