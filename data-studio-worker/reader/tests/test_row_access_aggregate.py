import tempfile
import unittest
from pathlib import Path

import pyarrow as pa
import pyarrow.parquet as pq

from chart_aggregate_duckdb import aggregate_parquet


class RowAccessAggregateTests(unittest.TestCase):
    def setUp(self):
        self.directory = tempfile.TemporaryDirectory()
        self.path = Path(self.directory.name)
        pq.write_table(pa.table({'healthcare':['Menteng','Kedoya','Cibubur','Menteng'],
                                 'category':['A','A','A','B']}), self.path/'part.parquet')
        self.spec = {'dimension':'category', 'aggregation':'count', 'chart_type':'column', 'limit':30, 'sort':'dimension_asc'}

    def tearDown(self): self.directory.cleanup()

    def test_allowed_rows_are_filtered_before_count(self):
        result = aggregate_parquet(self.path, self.spec, {'column':'healthcare', 'values':['Menteng','Kedoya']})
        self.assertEqual([(r['dimension'],r['value']) for r in result['rows']], [('A',2.0),('B',1.0)])

    def test_no_grants_produce_no_rows(self):
        result = aggregate_parquet(self.path, self.spec, {'column':'healthcare', 'values':[]})
        self.assertEqual(result['rows'], [])

    def test_exact_values_preserve_case_spaces_and_exclude_null(self):
        values=['Menteng','MENTENG','Menteng ',' Menteng',None,'Kedoya']
        pq.write_table(pa.table({'healthcare':values,'category':['A']*len(values)}),self.path/'part.parquet')
        for allowed, count in ((['Menteng'],1), (['MENTENG'],1), (['Menteng '],1),
                               ([' Menteng'],1), (['Menteng','Kedoya','Menteng'],2)):
            with self.subTest(allowed=allowed):
                result=aggregate_parquet(self.path,self.spec,{'column':'healthcare','values':allowed})
                self.assertEqual([(row['dimension'],row['value']) for row in result['rows']],[('A',float(count))])

    def test_changing_policy_does_not_reuse_previous_aggregate(self):
        for allowed, expected in ((['Menteng'],[('A',1.0),('B',1.0)]),
                                  (['Kedoya'],[('A',1.0)]), ([],[])):
            with self.subTest(allowed=allowed):
                result=aggregate_parquet(self.path,self.spec,{'column':'healthcare','values':allowed})
                self.assertEqual([(row['dimension'],row['value']) for row in result['rows']],expected)

    def test_chart_filters_cannot_expand_access(self):
        spec = {**self.spec, 'filters':[{'column':'healthcare','operator':'eq','value':'Cibubur'}]}
        result = aggregate_parquet(self.path, spec, {'column':'healthcare', 'values':['Menteng']})
        self.assertEqual(result['rows'], [])

    def test_unknown_column_and_invalid_values_fail_closed(self):
        for policy in ({'column':'missing','values':['x']}, {'column':'healthcare','values':[None]}):
            with self.subTest(policy=policy), self.assertRaises(ValueError):
                aggregate_parquet(self.path, self.spec, policy)


if __name__ == '__main__': unittest.main()
