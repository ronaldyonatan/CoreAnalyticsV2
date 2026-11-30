import unittest
from unittest.mock import patch, MagicMock

from app.connectors.sqlserver import SqlServerTarget
from app.services.studio_bounded_source_query import parse_bounded_query, resolve_bounded_relation


class BoundedSavedQueryTests(unittest.TestCase):
    def test_only_bounded_single_table_shapes_are_accepted(self):
        self.assertEqual(parse_bounded_query('select * from Public.Item LIMIT 10;', 'postgresql'),
                         {'dialect':'postgresql','catalog':None,'schema':'public','table':'item','row_limit':10})
        self.assertEqual(parse_bounded_query('SELECT TOP (10) * FROM [Db].[dbo].[Item]', 'sqlserver'),
                         {'dialect':'sqlserver','catalog':'Db','schema':'dbo','table':'Item','row_limit':10})
        self.assertEqual(parse_bounded_query('SELECT * FROM "Item" LIMIT 10','postgresql')['table'],'Item')
        for dialect, query in (
            ('postgresql','SELECT * FROM Item LIMIT 10001'),
            ('postgresql','SELECT * FROM public.Item LIMIT 10 OFFSET 1'),
            ('postgresql','SELECT * FROM Item LIMIT 10; SELECT 1'),
            ('postgresql','SELECT * FROM f() LIMIT 10'),
            ('postgresql','SELECT * FROM Item LIMIT 5 /* comment */'),
            ('sqlserver','SELECT TOP (10) PERCENT * FROM dbo.Item'),
            ('sqlserver','SELECT TOP (10) * FROM Linked.Db.dbo.Item'),
            ('sqlserver','SELECT TOP (10) * FROM dbo.Item UNION SELECT * FROM dbo.Other'),
            ('sqlserver','SELECT TOP (10) * FROM dbo.Item WITH (NOLOCK)'),
            ('sqlserver','SELECT TOP (10) [Item] FROM dbo.Items'),
        ):
            with self.subTest(query=query), self.assertRaisesRegex(ValueError,'BOUNDED_QUERY_'):
                parse_bounded_query(query,dialect)

    def test_sql_server_checks_catalog_identity_and_resolves_user_base_table(self):
        target = SqlServerTarget('db.example',1433,'Db','reader','fixture')
        plan = parse_bounded_query('SELECT TOP (10) * FROM [DB].[dbo].[item]', 'sqlserver')
        conn, cursor = MagicMock(), MagicMock()
        conn.cursor.return_value = cursor
        with patch('app.connectors.sqlserver.open_readonly_connection',return_value=conn):
            cursor.fetchone.side_effect = [(12,12), ('dbo','Item')]
            self.assertEqual(resolve_bounded_relation(target,plan,'sqlserver'),
                             {'source_schema':'dbo','source_name':'Item'})
            self.assertEqual(cursor.execute.call_args_list[0].args[1:],('DB',))
            self.assertIn("o.type='U'",cursor.execute.call_args_list[1].args[0])
            self.assertEqual(cursor.execute.call_args_list[1].args[1:],('dbo','item'))
            cursor.execute.reset_mock()
            cursor.fetchone.side_effect = [(11,12)]
            with self.assertRaisesRegex(ValueError,'BOUNDED_QUERY_CATALOG_MISMATCH'):
                resolve_bounded_relation(target,plan,'sqlserver')
            self.assertEqual(cursor.execute.call_count,1)
