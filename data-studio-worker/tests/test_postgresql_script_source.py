import tempfile
import unittest
from types import SimpleNamespace
from unittest.mock import MagicMock, patch

import pyarrow.parquet as pq
from app.postgresql_script_source import stage_source, _JsonText

CONNECTION = '301318dd-5547-49a4-b02e-7345f761d969'
ENV = {'STUDIO_SQL_SCRIPT_DATASET_DEV_ENABLED':'true', 'STUDIO_POSTGRESQL_SCRIPT_DATASET_DEV_ENABLED':'true',
       'STUDIO_POSTGRESQL_SCRIPT_DEV_CONNECTION_ID':CONNECTION, 'STUDIO_SQL_ALLOW_PRIVATE':'true'}


def source():
    return {'id':'source', 'kind':'postgresql_script', 'address':'10.8.0.5', 'hostname':'db.internal',
            'port':5432, 'database':'db', 'username':'reader', 'password':'synthetic', 'encrypt':False,
            'timeout':10, 'connection_id':CONNECTION, 'script':'SELECT 1 AS value'}


class PostgreSQLScriptSourceTests(unittest.TestCase):
    def test_all_connections_accepts_new_uuid_but_keeps_address_policy(self):
        connection = MagicMock()
        connect = MagicMock(return_value=connection)
        env = {**ENV, 'STUDIO_SQL_SCRIPT_ALL_CONNECTIONS_ENABLED':'true'}
        item = {**source(), 'connection_id':'00000000-0000-4000-8000-000000000001'}
        with tempfile.TemporaryDirectory() as folder, patch.dict('os.environ', env, clear=True), patch('app.postgresql_script_source.stage_sql_script', return_value=('staged', 1)):
            self.assertEqual(stage_source(item, folder, connect=connect), ('staged', 1))
            with self.assertRaises(ValueError):
                stage_source({**item, 'address':'127.0.0.1'}, folder, connect=connect)
        connect.assert_called_once()

    def test_stages_rows_and_connects_to_validated_address_once(self):
        cursor = MagicMock()
        cursor.description = [SimpleNamespace(name='value', type_code=23, precision=None, scale=None)]
        cursor.fetchmany.side_effect = [[(1,), (2,)], []]
        cursor.nextset.return_value = None
        connection = MagicMock()
        connection.cursor.return_value = cursor
        connect = MagicMock(return_value=connection)
        with tempfile.TemporaryDirectory() as folder, patch.dict('os.environ', ENV, clear=True):
            path, count = stage_source(source(), folder, connect=connect)
            self.assertEqual(pq.read_table(path).to_pydict(), {'value':[1,2]})
        self.assertEqual(count, 2)
        cursor.execute.assert_called_once_with('SELECT 1 AS value')
        self.assertEqual(connect.call_args.kwargs['hostaddr'], '10.8.0.5')
        self.assertEqual(connect.call_args.kwargs['sslmode'], 'disable')
        connection.close.assert_called_once()

    def test_denied_connection_never_connects(self):
        item = source()
        item['connection_id'] = '00000000-0000-4000-8000-000000000001'
        connect = MagicMock()
        with tempfile.TemporaryDirectory() as folder, patch.dict('os.environ', ENV, clear=True), self.assertRaises(ValueError):
            stage_source(item, folder, connect=connect)
        connect.assert_not_called()

    def test_unsupported_type_fails_closed(self):
        cursor = MagicMock()
        cursor.description = [SimpleNamespace(name='point', type_code=600, precision=None, scale=None)]
        cursor.fetchone.return_value = None
        connection = MagicMock()
        connection.cursor.return_value = cursor
        with tempfile.TemporaryDirectory() as folder, patch.dict('os.environ', ENV, clear=True), self.assertRaisesRegex(ValueError, 'QUERY_RESULT_TYPE_UNSUPPORTED'):
            stage_source(source(), folder, connect=lambda **_: connection)

    def test_json_and_varchar_domain_are_preserved(self):
        cursor = MagicMock()
        catalog = MagicMock()
        catalog.fetchone.return_value = ('d', 1043)
        cursor.description = [SimpleNamespace(name='payload', type_code=3802, precision=None, scale=None),
                              SimpleNamespace(name='domain_col', type_code=32092, precision=None, scale=None)]
        cursor.fetchmany.side_effect = [[(_JsonText('null'), 'value'), (None, 'other')], []]
        cursor.nextset.return_value = None
        connection = MagicMock()
        connection.cursor.side_effect = [cursor, catalog]
        with tempfile.TemporaryDirectory() as folder, patch.dict('os.environ', ENV, clear=True):
            path, count = stage_source(source(), folder, connect=lambda **_: connection)
            self.assertEqual(pq.read_table(path).to_pydict(), {'payload':['null', None], 'domain_col':['value', 'other']})
        self.assertEqual(count, 2)
        catalog.execute.assert_called_once_with('SELECT typtype, typbasetype FROM pg_catalog.pg_type WHERE oid=%s', (32092,))


if __name__ == '__main__': unittest.main()
