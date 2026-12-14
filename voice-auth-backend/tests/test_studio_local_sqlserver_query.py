import unittest
from unittest.mock import MagicMock, patch
from types import SimpleNamespace

from app.services.studio_local_sqlserver_query import local_query_tables, verify_local_base_tables


class LocalSQLServerQueryTests(unittest.TestCase):
    def test_user_join_targets_only_named_tables(self):
        query = ('select a.*, b.[HealthcareName] from [BI_DailyTracking] a '
                 'left join [dbo].[DB_healthcare] b on b.[HealthcareID] = a.[HealthcareID]')
        self.assertEqual(local_query_tables(query), [(None, 'BI_DailyTracking'), ('dbo', 'DB_healthcare')])

    def test_cross_database_functions_and_unchecked_sources_are_rejected(self):
        for query in ('SELECT * FROM remote.db.dbo.table1', 'SELECT dbo.fn() FROM dbo.a',
                      'SELECT evil() FROM dbo.a', 'SELECT * FROM dbo.a, dbo.b',
                      'SELECT * FROM dbo.a CROSS APPLY dbo.fn(a.id)',
                      'SELECT * FROM (SELECT * FROM dbo.a) x',
                      'SELECT * FROM dbo.a; DELETE FROM dbo.a'):
            with self.subTest(query=query), self.assertRaises(ValueError):
                local_query_tables(query)

    def test_quoted_identifiers_are_not_interpreted_as_sql(self):
        self.assertEqual(local_query_tables("SELECT a.[from] FROM [some]]table] a WHERE a.name='JOIN x'"),
                         [(None, 'some]table')])

    def test_metadata_check_requires_visible_base_tables(self):
        db, cursor = MagicMock(), MagicMock()
        db.cursor.return_value = cursor
        cursor.fetchone.return_value = (12,)
        with patch('app.connectors.sqlserver.open_readonly_connection', return_value=db):
            verify_local_base_tables(SimpleNamespace(timeout=10), 'SELECT * FROM [dbo].[Patient]')
        self.assertEqual(cursor.execute.call_args.args[1], '[dbo].[Patient]')
        self.assertIn("o.type='U'", cursor.execute.call_args.args[0])
        cursor.fetchone.return_value = None
        with patch('app.connectors.sqlserver.open_readonly_connection', return_value=db), \
             self.assertRaisesRegex(ValueError, 'QUERY_LOCAL_BASE_TABLE_REQUIRED'):
            verify_local_base_tables(SimpleNamespace(timeout=10), 'SELECT * FROM dbo.Patient')


if __name__ == '__main__':
    unittest.main()
