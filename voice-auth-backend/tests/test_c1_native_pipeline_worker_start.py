import importlib.util
import os
from pathlib import Path
import unittest
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[2]
spec = importlib.util.spec_from_file_location('c1_studio_final_native_one_pass', ROOT/'scripts/c1_studio_final_native_one_pass.py')
preview = importlib.util.module_from_spec(spec)
spec.loader.exec_module(preview)


class WorkerStartTests(unittest.TestCase):
    def test_worker_environment_has_only_worker_credential(self):
        with patch.dict(os.environ, {'PATH':'/bin', 'CORE_IDENTITY_PG_PASSWORD':'application-secret',
                                    'C1_PIPELINE_WORKER_PASSWORD':'old-secret', 'BEAM_TOKEN':'beam-secret'}, clear=True):
            env = preview.native_pipeline_worker_env('worker-secret', Path('/tmp/storage'), Path('/tmp/python'))
        self.assertEqual(env['C1_PIPELINE_WORKER_PASSWORD'], 'worker-secret')
        self.assertEqual(env['STUDIO_BATCH_STORAGE_ROOT'], '/tmp/storage')
        self.assertEqual(env['STUDIO_BATCH_DRIVER_MODE'], 'local')
        self.assertNotIn('CORE_IDENTITY_PG_PASSWORD', env)
        self.assertNotIn('BEAM_TOKEN', env)

    def test_missing_worker_credential_is_rejected(self):
        with self.assertRaises(preview.Blocked):
            preview.native_pipeline_worker_env('', Path('/tmp/storage'), Path('/tmp/python'))

    def test_direct_worker_limits_private_destinations(self):
        with patch.dict(os.environ, {'PATH':'/bin'}, clear=True):
            env = preview.native_pipeline_worker_env('worker-secret',Path('/tmp/storage'),Path('/tmp/python'),
                direct_sources=True,native_sql_ips=['172.16.20.12'],native_sql_cert_ips=['172.16.20.12'])
        self.assertEqual(env['STUDIO_SQL_ALLOWED_NETWORKS'],'172.16.20.12/32')
        self.assertEqual(env['C1_PIPELINE_TRUSTED_CERT_IPS'],'172.16.20.12')
        with self.assertRaises(preview.Blocked):
            preview.native_pipeline_worker_env('worker-secret',Path('/tmp/storage'),Path('/tmp/python'),
                direct_sources=True,native_sql_ips=[],native_sql_cert_ips=['172.16.20.12'])
