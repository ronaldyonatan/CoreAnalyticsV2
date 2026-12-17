import os
import sys
import types
import unittest
from unittest.mock import patch

from app.services import core_pg_pool


class FakePool:
    def __init__(self, **kwargs):
        self.kwargs = kwargs['kwargs']

    def open(self):
        pass

    def close(self, **kwargs):
        pass

    @staticmethod
    def check_connection(conn):
        pass


class PoolProfileTests(unittest.TestCase):
    def tearDown(self):
        core_pg_pool.close_pool()

    def test_production_requires_configured_tls_and_worker_role(self):
        env = {'CORE_PG_POOL_PROFILE': 'production', 'C1_PIPELINE_WORKER_HOST': 'db.example',
               'C1_PIPELINE_WORKER_PORT': '5432', 'C1_PIPELINE_WORKER_SSLROOTCERT': '/ca.pem'}
        params = dict(host='db.example', port=5432, dbname='coreanalytics',
                      user='coreanalytics_pipeline_worker', password='test', sslmode='verify-full',
                      sslrootcert='/ca.pem', gssencmode='disable')
        with patch.dict(os.environ, env, clear=True), patch.dict(sys.modules, {'psycopg_pool': types.SimpleNamespace(ConnectionPool=FakePool)}):
            for key, value in [('sslmode', 'require'), ('sslrootcert', '/other'), ('host', 'other'),
                               ('user', 'postgres'), ('dbname', 'other')]:
                with self.subTest(key=key), self.assertRaises(ValueError):
                    core_pg_pool._get_pool('studio-worker', dict(params, **{key: value}))
            self.assertIsInstance(core_pg_pool._get_pool('studio-worker', params), FakePool)

    def test_local_rejects_remote_host(self):
        params = dict(host='remote', port=5432, dbname='coreanalytics', user='coreanalytics_app', password='test')
        with patch.dict(os.environ, {}, clear=True), patch.dict(sys.modules, {'psycopg_pool': types.SimpleNamespace(ConnectionPool=FakePool)}):
            with self.assertRaises(ValueError):
                core_pg_pool._get_pool('voice-auth', params)


if __name__ == '__main__':
    unittest.main()
