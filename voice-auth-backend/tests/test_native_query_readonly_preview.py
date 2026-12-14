import unittest
from unittest.mock import MagicMock, patch

from app.connectors.sqlserver import SqlServerTarget
from app.services.studio_source_query_sqlserver import preview_readonly_connection_query


class ReadonlyQueryPreviewTests(unittest.TestCase):
    def setUp(self):
        self.target = SqlServerTarget('fixture', 1433, 'fixture', 'reader', 'fixture')
        self.connection = MagicMock()
        self.cursor = self.connection.cursor.return_value
        self.cursor.fetchone.return_value = ('reader', 0, 0, 0, 0, 0, 0, 0, 0)
        self.cursor.description = [('item',)]
        self.cursor.fetchmany.return_value = [('ok',)]
        self.cursor.nextset.return_value = None

    def run_preview(self, query):
        return preview_readonly_connection_query(self.target, query, connect=lambda _: self.connection)

    @patch('pyodbc.pooling', False)
    def test_join_uses_single_checked_connection(self):
        sql = 'SELECT a.item FROM dbo.a a JOIN dbo.b b ON a.id = b.id'
        self.assertEqual(self.run_preview(sql)['rows'], [['ok']])
        self.cursor.execute.assert_any_call('EXEC sys.sp_executesql ?', sql)
        self.connection.close.assert_called_once()

    @patch('pyodbc.pooling', False)
    def test_privileged_identity_is_rejected_before_query(self):
        self.cursor.fetchone.return_value = ('sa', 1, 0, 0, 0, 0, 0, 0, 0)
        with self.assertRaisesRegex(ValueError, 'QUERY_EXECUTION_IDENTITY_UNSAFE'):
            self.run_preview('SELECT * FROM dbo.a')
        self.assertEqual(self.cursor.execute.call_count, 1)

    @patch('pyodbc.pooling', False)
    def test_mutating_statement_never_opens_connection(self):
        with self.assertRaises(ValueError):
            self.run_preview('DELETE FROM dbo.a')
        self.connection.cursor.assert_not_called()


if __name__ == '__main__':
    unittest.main()
