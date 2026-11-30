"""No-DB contract tests for Phase 3C opt-in provider selection."""
import os
import unittest
from unittest.mock import patch
from app.services.identity_provider import pg_password_enabled, password_backend

class ContractTests(unittest.TestCase):
    def test_default_is_beam(self):
        with patch.dict(os.environ, {}, clear=True):
            self.assertFalse(pg_password_enabled())

    def test_unknown_provider_fails_closed(self):
        with patch.dict(os.environ, {'CORE_IDENTITY_PASSWORD_PROVIDER': 'postgre'}, clear=True):
            with self.assertRaises(RuntimeError):
                pg_password_enabled()

    def test_pg_requires_write_gate(self):
        with patch.dict(os.environ, {'CORE_IDENTITY_PASSWORD_PROVIDER': 'postgres'}, clear=True):
            with self.assertRaises(RuntimeError):
                pg_password_enabled()

    def test_pg_disallows_remote_host(self):
        with patch.dict(os.environ, {'CORE_IDENTITY_PASSWORD_PROVIDER': 'postgres',
               'CORE_IDENTITY_PG_ENABLE_WRITES': 'YES_LOCAL_ONLY',
               'CORE_IDENTITY_PG_HOST': '172.16.20.174'}, clear=True):
            with self.assertRaises(RuntimeError):
                pg_password_enabled()

    def test_pg_is_explicit_local_opt_in(self):
        with patch.dict(os.environ, {'CORE_IDENTITY_PASSWORD_PROVIDER': 'postgres',
               'CORE_IDENTITY_PG_ENABLE_WRITES': 'YES_LOCAL_ONLY',
               'CORE_IDENTITY_PG_HOST': '127.0.0.1'}, clear=True):
            self.assertTrue(pg_password_enabled())

if __name__ == '__main__':
    unittest.main(verbosity=2)
