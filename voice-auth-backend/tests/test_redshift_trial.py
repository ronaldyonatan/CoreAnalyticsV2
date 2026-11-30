import unittest
from dataclasses import replace
from unittest.mock import MagicMock, patch
from app.connectors import redshift_trial as r
from app.connectors.registry import resolve

class RedshiftTrial(unittest.TestCase):
    def setUp(self):
        self.t=r.make_target(dict(server_host='cluster.example.com',database_name='analytics',login_username='reader',password='dummy'))
    def test_registry(self):
        self.assertEqual(self.t.port,5439)
        self.assertEqual(resolve('redshift').capabilities,{'test'})
        with self.assertRaises(ValueError): resolve('redshift').browse(self.t)
    def test_tls(self):
        for t in (replace(self.t,encrypt=False),replace(self.t,trust_server_certificate=True)):
            with self.assertRaisesRegex(ValueError,'RELATIONAL_TLS_REQUIRED'): r.validate_target(t)
    def test_port_policy(self):
        with patch.object(r,'validate_sqlserver_host',return_value=('cluster.example.com','8.8.8.8')) as p:
            r.validate_target(self.t)
            self.assertEqual(p.call_args.kwargs['default_ports'],'5439')
    def test_login(self):
        conn=MagicMock(); cur=conn.cursor.return_value.__enter__.return_value
        with patch.object(r,'_connect',return_value=conn):
            cur.fetchone.return_value=('analytics','Redshift 1.0')
            self.assertTrue(r.test_connection(self.t)['success'])
            cur.fetchone.return_value=('analytics','PostgreSQL 16')
            self.assertFalse(r.test_connection(self.t)['success'])
    def test_safe_failure(self):
        with patch.object(r,'_connect',side_effect=OSError('secret')):
            self.assertEqual(r.test_connection(self.t),{'success':False,'code':'REDSHIFT_CONNECTION_FAILED'})
