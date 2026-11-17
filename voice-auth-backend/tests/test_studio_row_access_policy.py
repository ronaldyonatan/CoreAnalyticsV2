import json
import unittest
from unittest.mock import MagicMock, patch

from app.services.studio_row_access_policy import RowAccessPolicyError, parse_resolved_policy, sql_predicate, reader_policy, text_column_predicate, validate_policy_spec


class ResolvedRowAccessTests(unittest.TestCase):
    def test_unprotected_dataset_does_not_invent_restrictions(self):
        self.assertFalse(parse_resolved_policy({'protected': False}).protected)

    def test_explicit_empty_restriction_denies_all(self):
        restriction = parse_resolved_policy({'protected': True, 'column': 'HealthcareID', 'values': []})
        self.assertTrue(restriction.denies_all)

    def test_user_and_group_values_are_unioned_and_deduplicated(self):
        restriction = parse_resolved_policy({'protected': True, 'column': 'HealthcareID', 'values': ['MENTENG', 'KEDOYA', 'MENTENG']})
        self.assertEqual(restriction.allowed_values, ('MENTENG', 'KEDOYA'))
        self.assertFalse(restriction.denies_all)

    def test_invalid_or_ambiguous_metadata_is_rejected(self):
        for value in (None, {}, {'protected': 1}, {'protected': False, 'values': ['x']},
                      {'protected': True, 'column': '', 'values': []},
                      {'protected': True, 'column': 'x', 'values': [None]},
                      {'protected': True, 'column': 'x', 'values': ['a\x00b']}):
            with self.subTest(value=value), self.assertRaises(RowAccessPolicyError):
                parse_resolved_policy(value)

    def test_predicates_quote_identifiers_and_bind_untrusted_values(self):
        value = "x' OR 1=1 --"
        for dialect, column, expected in [('sqlserver', 'branch]id', 'CONVERT(nvarchar(max),[branch]]id])'),
                                          ('postgresql', 'branch"id', 'CAST("branch""id" AS text) COLLATE "C" IN (%s)')]:
            restriction = parse_resolved_policy({'protected':True, 'column':column, 'values':[value]})
            clause, params = sql_predicate(restriction, [column], dialect)
            self.assertIn(expected, clause)
            self.assertEqual(json.loads(params[0]) if dialect == 'sqlserver' else list(params), [value])
            self.assertNotIn(value, clause)

    def test_denied_and_missing_column_fail_closed(self):
        restriction = parse_resolved_policy({'protected':True, 'column':'HealthcareID', 'values':[]})
        self.assertEqual(sql_predicate(restriction, ['HealthcareID'], 'sqlserver'), ('1=0', ()))
        with self.assertRaisesRegex(RowAccessPolicyError, 'ROW_ACCESS_COLUMN_UNAVAILABLE'):
            sql_predicate(restriction, [], 'postgresql')
        self.assertEqual(reader_policy(restriction, ['HealthcareID']), {'column':'HealthcareID', 'values':[]})
        self.assertIsNone(reader_policy(parse_resolved_policy({'protected':False}), []))

    def test_postgres_preview_applies_policy_before_limit(self):
        from app.connectors import postgresql_adapter
        connection=MagicMock()
        cursor=connection.cursor.return_value.__enter__.return_value
        cursor.fetchall.return_value=[]
        columns=[{'name':'HealthcareID','type':'character varying(50)'}]
        policy=parse_resolved_policy({'protected':True,'column':'HealthcareID','values':['Menteng']})
        with patch.object(postgresql_adapter,'_connect',return_value=connection), \
             patch.object(postgresql_adapter,'_object_metadata',return_value=(1,columns,columns)):
            postgresql_adapter.preview_postgresql_object(MagicMock(), {'schema':'public','name':'daily','type':'VIEW'}, row_access=policy)
        statement, parameters=cursor.execute.call_args.args
        self.assertIn('WHERE CAST("HealthcareID" AS text) COLLATE "C" IN (%s)',statement.as_string())
        self.assertEqual(parameters, ['Menteng',51,0])

    def test_fixed_width_and_non_text_columns_fail_closed(self):
        policy=parse_resolved_policy({'protected':True,'column':'healthcare','values':['001']})
        for dialect, typ in [('sqlserver','char'),('postgresql','character(10)'),('postgresql','integer')]:
            with self.subTest(dialect=dialect,typ=typ), self.assertRaisesRegex(RowAccessPolicyError,'TYPE_UNSUPPORTED'):
                text_column_predicate(policy,[{'name':'healthcare','type':typ}],dialect)

    def test_sqlserver_chart_enforces_policy_before_aggregation(self):
        from app.services.studio_chart_query import build_direct_query
        policy=parse_resolved_policy({'protected':True,'column':'HealthcareID','values':['Menteng']})
        spec={'dimension':'HealthcareID','measure':'','series':'','aggregation':'count',
              'chart_type':'bar','filters':[],'sort':'dimension_asc','limit':20}
        query,params=build_direct_query(spec,{'schema':'dbo','name':'daily'},
                                        [{'name':'HealthcareID','type':'nvarchar'}],row_access=policy)
        self.assertLess(query.index('WHERE'),query.index('GROUP BY'))
        self.assertIn('OPENJSON(?)',query)
        self.assertEqual(json.loads(params[0]),['Menteng'])

    def test_explicit_empty_restriction_denies_chart_rows(self):
        from app.services.studio_chart_query import build_direct_query
        policy=parse_resolved_policy({'protected':True,'column':'HealthcareID','values':[]})
        spec={'dimension':'HealthcareID','measure':'','series':'','aggregation':'count',
              'chart_type':'bar','filters':[],'sort':'dimension_asc','limit':20}
        query,params=build_direct_query(spec,{'schema':'dbo','name':'daily'},
                                        [{'name':'HealthcareID','type':'nvarchar'}],row_access=policy)
        self.assertIn('WHERE 1=0',query)
        self.assertEqual(params,[])

    def test_rule_input_accepts_user_and_group_but_not_duplicate_principals(self):
        user='11111111-1111-4111-8111-111111111111'; group='22222222-2222-4222-8222-222222222222'
        spec={'column':'HealthcareID','grants':[{'principal_type':'USER','principal_id':user,'values':['001','001']},
                                               {'principal_type':'GROUP','principal_id':group,'values':['002']}]}
        self.assertEqual(validate_policy_spec(spec)['grants'][0]['values'],['001'])
        with self.assertRaises(RowAccessPolicyError):
            validate_policy_spec({**spec,'grants':spec['grants']+[spec['grants'][0]]})


if __name__ == '__main__': unittest.main()
