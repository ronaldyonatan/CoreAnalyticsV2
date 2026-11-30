import unittest
from dataclasses import replace
from unittest.mock import MagicMock, patch
from app.connectors import relational_trial as r
from app.connectors.registry import resolve, capabilities

BODY = dict(server_host='db.example.com', database_name='analytics', login_username='reader', password='dummy')
SOURCE = dict(schema='analytics', name='items', type='BASE TABLE')

class RelationalTrial(unittest.TestCase):
    def test_registry_and_ports(self):
        for kind, port in [('azure_sql',1433),('mysql',3306),('mariadb',3306)]:
            spec=resolve(kind)
            self.assertEqual(spec.make_target(BODY).port,port)
            self.assertEqual(set(spec.capabilities),{'test','browse','preview'})
            with self.assertRaisesRegex(ValueError,'RELATIONAL_PIPELINE_NOT_SUPPORTED'):
                spec.bind_source(None,None,None,None)
        self.assertIn('bigquery',capabilities())

    def test_tls_and_port_policy(self):
        for kind in ('mysql','mariadb'):
            target=r.mysql_target(BODY,kind)
            for invalid in (replace(target,encrypt=False),replace(target,trust_server_certificate=True)):
                with self.assertRaisesRegex(ValueError,'RELATIONAL_TLS_REQUIRED'):
                    r.mysql_validate(invalid)
            with patch.object(r.sql,'validate_sqlserver_host',return_value=('host','8.8.8.8')) as policy:
                r.mysql_validate(target)
                self.assertEqual(policy.call_args.kwargs['port_policy_env'],'STUDIO_'+kind.upper()+'_ALLOWED_PORTS')
        with self.assertRaisesRegex(ValueError,'AZURE_SQL_HOST_INVALID'):
            r.azure_validate(r.azure_target(BODY))
        with self.assertRaisesRegex(ValueError,'RELATIONAL_TLS_REQUIRED'):
            r.azure_target(dict(BODY,encrypt_transport=False))

    def test_login_success_and_failure(self):
        target=r.mysql_target(BODY,'mysql')
        conn=MagicMock();cur=conn.cursor.return_value.__enter__.return_value
        cur.fetchone.return_value=('analytics','mock-server')
        with patch.object(r,'_connect',return_value=conn):
            self.assertTrue(r.mysql_test(target)['success'])
            cur.execute.assert_called_once_with('SELECT DATABASE(), VERSION()')
            conn.close.assert_called_once()
        with patch.object(r,'_connect',side_effect=OSError('secret must not leak')):
            self.assertEqual(r.mysql_test(target),{'success':False,'code':'RELATIONAL_CONNECTION_FAILED'})

    def test_browse_uses_parameterized_schema(self):
        target=r.mysql_target(BODY,'mariadb')
        conn=MagicMock();cur=conn.cursor.return_value.__enter__.return_value
        cur.fetchall.return_value=[('analytics','items','BASE TABLE'),('analytics','report','VIEW')]
        with patch.object(r,'_connect',return_value=conn):
            result=r.mysql_browse(target,"' OR 1=1",0,1)
        self.assertTrue(result['has_more']);self.assertEqual(len(result['items']),1)
        self.assertEqual(cur.execute.call_args.args[1],('analytics',"' OR 1=1",2,0))

    def test_preview_limits_and_quotes_identifiers(self):
        target=r.mysql_target(BODY,'mysql')
        conn=MagicMock();cur=conn.cursor.return_value.__enter__.return_value
        cur.fetchone.return_value=('BASE TABLE',)
        cur.fetchall.side_effect=[[('odd`name','varchar'),('blob','blob')],[('x',)]*51]
        with patch.object(r,'_connect',return_value=conn):
            result=r.mysql_preview(target,SOURCE,2)
        self.assertEqual(len(result['rows']),50);self.assertTrue(result['has_more'])
        self.assertEqual(result['omitted_columns'],1)
        query,params=cur.execute.call_args.args
        self.assertIn('`odd``name`',query);self.assertEqual(params,(51,50))

    def test_unsupported_features_fail_closed(self):
        target=r.mysql_target(BODY,'mysql')
        for kwargs in ({'filters':{'id':1}},{'sort':{'column':'id'}},{'row_access':object()}):
            with self.assertRaisesRegex(ValueError,'RELATIONAL_FILTER_OR_POLICY_UNSUPPORTED'):
                r.mysql_preview(target,SOURCE,**kwargs)
        with self.assertRaisesRegex(ValueError,'DATASET_SOURCE_INVALID'):
            r._source(target,dict(SOURCE,schema='other'))

if __name__=='__main__': unittest.main()
