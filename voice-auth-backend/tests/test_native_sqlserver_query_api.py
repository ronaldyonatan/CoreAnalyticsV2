import os
import unittest
from unittest.mock import MagicMock, patch
from uuid import UUID

from flask import Flask
from app.routes import c1_studio_native_connections_api as api
from app.studio_native_runtime import register_native_studio


class NativeSQLQueryAPITests(unittest.TestCase):
    def setUp(self):
        app = Flask(__name__)
        app.register_blueprint(api.native_connections_bp)
        self.client = app.test_client()
        self.url = f'/api/studio/native-connections/{UUID(int=2)}/sql-query-preview'
        self.env = patch.dict(os.environ, {'C1_STUDIO_NATIVE_CONNECTIONS_ENABLED': 'YES_LOCAL_ONLY',
                                          'C1_STUDIO_NATIVE_SQL_QUERY_PREVIEW': 'YES_LOCAL_ONLY'})
        self.env.start()
        self.addCleanup(self.env.stop)

    def test_anonymous_is_rejected_before_source_lookup(self):
        with patch.object(api, 'runtime_call') as lookup:
            self.assertEqual(self.client.post(self.url, json={'query': 'SELECT 1'}).status_code, 401)
            lookup.assert_not_called()

    def test_trial_disabled_before_source_lookup(self):
        with patch.dict(os.environ, {'C1_STUDIO_NATIVE_SQL_QUERY_PREVIEW': ''}), \
             patch.object(api, '_principal', return_value=str(UUID(int=1))), \
             patch.object(api, '_mutating'), patch.object(api, 'runtime_call') as lookup:
            self.assertEqual(self.client.post(self.url, json={'query': 'SELECT 1'}).status_code, 503)
            lookup.assert_not_called()

    def test_main_write_fence_allows_only_opted_in_preview(self):
        app = Flask(__name__)
        register_native_studio(app)
        client = app.test_client()
        with patch.dict(os.environ, {'C1_STUDIO_NATIVE_SQL_QUERY_PREVIEW': ''}):
            self.assertEqual(client.post(self.url, json={'query': 'SELECT 1'}).status_code, 423)
        with patch.dict(os.environ, {'C1_STUDIO_NATIVE_SQL_QUERY_PREVIEW': 'YES_LOCAL_ONLY'}):
            self.assertEqual(client.post(self.url, json={'query': 'SELECT 1'}).status_code, 401)

    def test_query_checks_connection_again_after_preview(self):
        record = {'success': True, 'version': 3}
        with patch.object(api, '_principal', return_value=str(UUID(int=1))), \
             patch.object(api, '_mutating'), \
             patch.object(api, 'runtime_call', side_effect=[record, {'success': True}]) as lookup, \
             patch.object(api, '_runtime_body', return_value={'connector_type': 'sqlserver'}), \
             patch.object(api, '_target', return_value=object()), \
             patch('app.services.studio_native_sqlserver_preview.preview',
                   return_value={'columns': ['x'], 'rows': [[1]], 'has_more': False}):
            result = self.client.post(self.url, json={'query': 'SELECT a.x FROM dbo.a a JOIN dbo.b b ON a.id=b.id'})
            self.assertEqual(result.status_code, 200)
            self.assertEqual(result.get_json()['data']['rows'], [[1]])
            self.assertEqual(lookup.call_args_list[1].args[1], 'CHECK_SOURCE')

    def test_mutating_query_rejected_before_source_lookup(self):
        with patch.object(api, '_principal', return_value=str(UUID(int=1))), \
             patch.object(api, '_mutating'), patch.object(api, 'runtime_call') as lookup:
            self.assertEqual(self.client.post(self.url, json={'query': 'DELETE FROM dbo.a'}).status_code, 400)
            lookup.assert_not_called()

    def test_column_search_is_parameterized_and_rechecks_access(self):
        url = self.url.replace('/sql-query-preview', '/sql-query-column-search?q=a%25')
        connection, cursor = MagicMock(), MagicMock()
        connection.cursor.return_value = cursor
        cursor.fetchmany.return_value = [('dbo', 'Patient', 'a%value')]
        target = MagicMock(timeout=10)
        with patch.object(api, '_principal', return_value=str(UUID(int=1))), \
             patch.object(api, 'runtime_call', side_effect=[{'success': True, 'version': 3}, {'success': True}]) as calls, \
             patch.object(api, '_runtime_body', return_value={'connector_type': 'sqlserver'}), \
             patch.object(api, '_target', return_value=target), \
             patch('app.connectors.sqlserver.open_readonly_connection', return_value=connection):
            result = self.client.get(url)
            self.assertEqual(result.status_code, 200)
            self.assertEqual(result.get_json()['data']['items'][0]['name'], 'a%value')
            self.assertEqual(cursor.execute.call_args.args[1], 'a\\%%')
            self.assertEqual(calls.call_args_list[1].args[1], 'CHECK_SOURCE')

    def test_columns_anonymous_cannot_access_source(self):
        url = self.url.replace('/sql-query-preview', '/sql-query-columns?schema=dbo&name=Patient&type=BASE%20TABLE')
        with patch.object(api, 'runtime_call') as lookup:
            self.assertEqual(self.client.get(url).status_code, 401)
            lookup.assert_not_called()

    def test_column_search_scopes_table_and_schema(self):
        url = self.url.replace('/sql-query-preview', '/sql-query-column-search?q=Heal&schema=dbo&table=Patient')
        connection, cursor = MagicMock(), MagicMock()
        connection.cursor.return_value = cursor
        cursor.fetchmany.return_value = []
        with patch.object(api, '_principal', return_value=str(UUID(int=1))), \
             patch.object(api, 'runtime_call', side_effect=[{'success': True, 'version': 3}, {'success': True}]), \
             patch.object(api, '_runtime_body', return_value={'connector_type': 'sqlserver'}), \
             patch.object(api, '_target', return_value=MagicMock(timeout=10)), \
             patch('app.connectors.sqlserver.open_readonly_connection', return_value=connection):
            self.assertEqual(self.client.get(url).status_code, 200)
            self.assertEqual(cursor.execute.call_args.args[1:], ('Heal%', '[dbo].[Patient]', '[dbo].[Patient]'))

    def test_catalog_advertises_reviewed_connections_only(self):
        one, two = str(UUID(int=1)), str(UUID(int=2))
        rows = [{'connection_type':'sqlserver', 'connection_id':one},
                {'connector_type':'sqlserver', 'connection_id':two, 'login_username':'reader'},
                {'connection_type':'sqlserver', 'connection_id':two, 'login_username':'wrong'},
                {'connection_type':'sqlserver', 'connection_id':str(UUID(int=3))},
                {'connection_type':'postgresql', 'connection_id':one}]
        with patch.dict(os.environ, {'C1_STUDIO_NATIVE_SQL_QUERY_SAVE':'YES_LOCAL_ONLY'}), \
             patch.object(api, '_principal', return_value=one), \
             patch.object(api, 'approved_connections', return_value={one:None,two:'reader'}), \
             patch.object(api, 'call', return_value={'success':True,'data':rows}):
            data = self.client.get('/api/studio/native-connections').get_json()['data']
            self.assertEqual([r['sql_query_enabled'] for r in data], [True,True,False,False,False])

    def test_additional_connection_must_still_match_reviewed_login_on_save(self):
        url = self.url.replace('/sql-query-preview', '/sql-query-datasets')
        with patch.dict(os.environ, {'C1_STUDIO_NATIVE_SQL_QUERY_SAVE':'YES_LOCAL_ONLY'}), \
             patch.object(api, '_principal', return_value=str(UUID(int=1))), patch.object(api, '_mutating'), \
             patch.object(api, 'approved_connections', return_value={str(UUID(int=2)):'reader'}), \
             patch.object(api, 'runtime_call', return_value={'success':True,'version':1}), \
             patch.object(api, '_runtime_body', return_value={'connector_type':'sqlserver','login_username':'changed'}), \
             patch('app.services.studio_native_sqlserver_preview.preview') as preview:
            result=self.client.post(url,json={'dataset_name':'Test','description':'','query':'SELECT 1'})
            self.assertEqual(result.status_code,403)
            preview.assert_not_called()

    def test_save_is_disabled_without_explicit_local_opt_in(self):
        url = self.url.replace('/sql-query-preview', '/sql-query-datasets')
        with patch.dict(os.environ, {'C1_STUDIO_NATIVE_SQL_QUERY_SAVE': ''}), \
             patch.object(api, '_principal', return_value=str(UUID(int=1))), \
             patch.object(api, '_mutating'), patch.object(api, 'runtime_call') as lookup:
            result = self.client.post(url, json={'dataset_name': 'Test', 'description': '', 'query': 'SELECT 1'})
            self.assertEqual(result.status_code, 503)
            lookup.assert_not_called()

    def test_save_checks_source_and_readonly_preview_before_persisting(self):
        url = self.url.replace('/sql-query-preview', '/sql-query-datasets')
        with patch.dict(os.environ, {'C1_STUDIO_NATIVE_SQL_QUERY_SAVE': 'YES_LOCAL_ONLY',
                                     'STUDIO_DATASET_QUERY_CONNECTION_ID': str(UUID(int=2))}), \
             patch.object(api, '_principal', return_value=str(UUID(int=1))), patch.object(api, '_mutating'), \
             patch.object(api, 'runtime_call', side_effect=[{'success': True, 'version': 3}, {'success': True}]) as lookup, \
             patch.object(api, '_runtime_body', return_value={'connector_type': 'sqlserver'}), \
             patch.object(api, '_target', return_value=object()), \
             patch('app.services.studio_local_sqlserver_query.verify_local_base_tables'), \
             patch('app.services.studio_native_sqlserver_preview.preview') as preview, \
             patch('app.services.studio_native_sqlserver_query.create', return_value={'success': True, 'data': {}}) as create:
            result = self.client.post(url, json={'dataset_name': 'Test', 'description': '', 'query': 'SELECT 1'})
            self.assertEqual(result.status_code, 201)
            preview.assert_called_once()
            self.assertEqual(lookup.call_args_list[1].args[1], 'CHECK_SOURCE')
            create.assert_called_once()

    def test_read_and_edit_query_remain_connection_authorized(self):
        url=f'/api/studio/native-connections/stored-datasets/{UUID(int=3)}/sql-query'
        current={'success':True,'data':{'connection_id':str(UUID(int=2)),'version':1,'query':'SELECT * FROM dbo.a'}}
        with patch.dict(os.environ, {'C1_STUDIO_NATIVE_SQL_QUERY_SAVE':'YES_LOCAL_ONLY',
                                     'STUDIO_DATASET_QUERY_CONNECTION_ID':str(UUID(int=2))}), \
             patch.object(api, '_principal', return_value=str(UUID(int=1))), patch.object(api, '_mutating'), \
             patch.object(api, 'runtime_call', side_effect=[{'success':True,'version':3},{'success':True}]), \
             patch.object(api, '_runtime_body', return_value={'connector_type':'sqlserver'}), \
             patch.object(api, '_target', return_value=object()), \
             patch('app.services.studio_local_sqlserver_query.verify_local_base_tables'), \
             patch('app.services.studio_native_sqlserver_preview.preview'), \
             patch('app.services.studio_native_sqlserver_query.edit', side_effect=[current,current,{'success':True,'data':{'version':2}}]):
            self.assertEqual(self.client.get(url).get_json()['data']['query'],'SELECT * FROM dbo.a')
            self.assertEqual(self.client.put(url,json={'query':'SELECT * FROM dbo.a','expected_version':1}).status_code,200)


if __name__ == '__main__':
    unittest.main()
