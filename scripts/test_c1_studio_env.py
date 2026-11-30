"""Offline tests for private local env loading; no actual database required."""
import os
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

from c1_studio_env import load_private_local_env, LocalEnvError


class LocalEnvironmentTests(unittest.TestCase):
    def test_explicit_secure_file_load_and_shell_override(self):
        with tempfile.TemporaryDirectory() as td:
            file = Path(td) / 'local.env'
            file.write_text('C1_STUDIO_MAIN_ADMIN_PASSWORD="with # and spaces"\nCORE_IDENTITY_PG_PASSWORD="app-value"\nC1_PIPELINE_WORKER_PASSWORD="worker-value"\nUNRELATED_DANGEROUS=ignored\n')
            file.chmod(0o600)
            environ = {'CORE_STUDIO_ENV_FILE': str(file), 'CORE_IDENTITY_PG_PASSWORD': 'shell-app'}
            self.assertTrue(load_private_local_env(environ))
            self.assertEqual(environ['C1_STUDIO_MAIN_ADMIN_PASSWORD'], 'with # and spaces')
            self.assertEqual(environ['CORE_IDENTITY_PG_PASSWORD'], 'shell-app')
            self.assertEqual(environ['C1_PIPELINE_WORKER_PASSWORD'], 'worker-value')
            self.assertNotIn('UNRELATED_DANGEROUS', environ)

    def test_explicit_missing_file_fails_closed(self):
        with tempfile.TemporaryDirectory() as td:
            with self.assertRaisesRegex(LocalEnvError, 'FILE_NOT_FOUND'):
                load_private_local_env({'CORE_STUDIO_ENV_FILE': str(Path(td) / 'absent.env')})

    def test_insecure_permissions_rejected(self):
        with tempfile.TemporaryDirectory() as td:
            file = Path(td) / 'local.env'
            file.write_text('C1_STUDIO_MAIN_ADMIN_PASSWORD="example"\n')
            file.chmod(0o644)
            with self.assertRaisesRegex(LocalEnvError, 'PERMISSIONS_REQUIRE_OWNER'):
                load_private_local_env({'CORE_STUDIO_ENV_FILE': str(file)})

    def test_symlink_rejected(self):
        with tempfile.TemporaryDirectory() as td:
            file = Path(td) / 'target.env'
            file.write_text('C1_STUDIO_MAIN_ADMIN_PASSWORD="example"\n')
            file.chmod(0o600)
            link = Path(td) / 'symlink.env'
            link.symlink_to(file)
            with self.assertRaisesRegex(LocalEnvError, 'SYMLINK_BLOCKED'):
                load_private_local_env({'CORE_STUDIO_ENV_FILE': str(link)})


if __name__ == '__main__':
    unittest.main()
