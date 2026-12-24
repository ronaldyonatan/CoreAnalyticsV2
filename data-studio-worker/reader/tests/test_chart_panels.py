import datetime
import unittest
from pathlib import Path
from tempfile import TemporaryDirectory

import pyarrow as pa
import pyarrow.parquet as pq
from chart_aggregate_duckdb import aggregate_parquet


class PanelTests(unittest.TestCase):
    def setUp(self):
        temp = TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        pq.write_table(pa.table({
            'day': [datetime.date(2024, m, d) for m, d in [(1, 1), (2, 1), (2, 1), (2, 29), (2, 29), (3, 1)]],
            'org': ['a', 'a', 'a', 'b', 'a', 'a'], 'ref': ['1','2','2','2','3','4'],
            'split': ['M','F','F','F','M','M'], 'new': [True, False, False, False, True, True],
            'age': [24,25,25,25,45,66], 'account': ['x','x     ','y','x','z  ','x'],
            'qty': [1,2,3,4,5,6], 'amount': [20,10,15,500,30,15],
        }), self.root / 'example.parquet')
        self.spec = {'limit':250, 'aggregation':'count', 'chart_type':'calendar_combo', 'dimension':'day',
                     'panel':{'type':'calendar_combo','period':'2024-02',
                              'bars':[{'field':'qty','match':'account','values':s} for s in ['x','y,z']],
                              'line':{'field':'amount'}}}

    def test_cross_filter_profile_categories_and_scope(self):
        spec = dict(dimension='', chart_type='kpi', aggregation='sum', measure='amount')
        def total(field, operator, value):
            query = dict(spec, filters=[dict(column=field, operator=operator, value=value)])
            result = aggregate_parquet(self.root, query, dict(column='org', values=['a']))
            return result['rows'][0]['value']
        self.assertEqual(total('new','profile_in','true,1'),65)
        self.assertEqual(total('new','profile_rest','true,1'),25)
        self.assertEqual(total('split','profile_in','f,P'),25)
        self.assertEqual(total('age','profile_band','1:25,45,66'),25)
        self.assertEqual(total('age','profile_band','3:25,45,66'),15)
        self.assertIsNone(total('split','profile_in',"M') OR TRUE --"))
        with self.assertRaises(ValueError):
            total('age','profile_band','1:45,25,66')

    def test_profile_remainder_includes_null_like_the_donut(self):
        pq.write_table(pa.table({'patient':[' true ', '1', None, '0', 'FALSE']}),
                       self.root / 'example.parquet')
        for op, expected in [('profile_in', 2), ('profile_rest', 3)]:
            result = aggregate_parquet(self.root, dict(chart_type='kpi', aggregation='count',
                filters=[dict(column='patient',operator=op,value='true,1')]))
            self.assertEqual(result['rows'][0]['value'],expected)

    def run_query(self, access=None):
        out = aggregate_parquet(self.root, self.spec, access)
        self.assertFalse(out['truncated'])
        return {(r['dimension'],r['series']):r['value'] for r in out['rows']}

    def test_stacks_line_and_ytd_respect_scope_and_leap_day(self):
        result = self.run_query({'column':'org','values':['a']})
        self.assertEqual(result[('2024-02-01','bar0')], 2)
        self.assertEqual(result[('2024-02-01','bar1')], 3)
        self.assertEqual(result[('2024-02-01','line')], 25)
        self.assertEqual(result[('2024-02-29','bar1')], 5)
        self.assertEqual(result[('2024-02','ytd')], 25)
        self.assertEqual(len(result),7)
        self.spec['panel']['period']=''
        self.spec['filters']=[{'column':'org','operator':'eq','value':'b'}]
        self.assertEqual(self.run_query()[('2024-02','ytd')],500)
        self.spec['panel']['bars'][0]['field']='unavailable'
        with self.assertRaises(ValueError):
            self.run_query()

    def test_distinct_before_bands_and_both_tabs(self):
        self.spec.update(chart_type='profile_mix',dimension='age',
                         panel={'type':'profile_mix','key':'ref','scope':'org','breaks':'25,45,66',
                                'groups':[{'field':'split','values':'M,L','other':'F,P'},
                                          {'field':'new','values':'true,1','other':''}]})
        result=self.run_query()
        self.assertEqual(result[('1','0b')],2)
        self.assertEqual(result[('1','1b')],2)
        self.assertEqual(result[('0','0a')],1)
        self.assertEqual(result[('2','1a')],1)
        self.assertEqual(result[('3','1a')],1)
        self.assertEqual(sum(result.values()),10)
        self.assertEqual(self.run_query({'column':'org','values':['a']})[('1','0b')],1)
        self.assertFalse(self.run_query({'column':'org','values':[]}))

    def test_month_uses_year_and_retains_filters(self):
        self.spec['properties']={'calendarGrain':'month'}
        data=self.run_query({'column':'org','values':['a']})
        self.assertEqual(data[('2024-02','year')],None)
        self.assertEqual(data[('2024-01','bar0')],1)
        self.assertEqual(data[('2024-02','bar1')],8)
        self.assertEqual(data[('2024-02','line')],55)
        self.assertEqual(data[('2024-03','line')],15)
        self.spec['filters']=[dict(column='day',operator='lt',value='2024-03-01')]
        self.assertNotIn(('2024-03','line'),self.run_query())

    def test_multiple_donuts_are_scoped_and_independent(self):
        visits=dict(aggregate='distinct',field='ref',scope='org',match='',values='')
        revenue=dict(aggregate='sum',field='amount',match='',values='')
        self.spec.update(chart_type='donut',dimension='split',
            filters=[dict(column='day',operator='gte',value='2024-02-01')],
            panel={'type':'donut','metrics':[visits,dict(revenue,match='account',values='x,z'),revenue]})
        data=self.run_query()
        self.assertEqual([data[('F','m'+str(i))] for i in range(3)], [2,510,525])
        data=self.run_query({'column':'org','values':['a']})
        self.assertEqual([data[('F','m'+str(i))] for i in range(3)], [1,10,25])
        self.assertFalse(self.run_query({'column':'org','values':[]}))
        self.spec['panel']['metrics']=[dict(revenue,field='unknown')]
        with self.assertRaises(ValueError):
            self.run_query()

class DynamicProfileTests(unittest.TestCase):
    def test_tabs_top_and_raw_filter(self):
        with TemporaryDirectory() as folder:
            root = Path(folder)
            pq.write_table(pa.table({'id':[1,1,2,3,4], 'age':[12,12,30,55,80],
                                     'kind':['A,B','A,B','A,B',None,'C']}),
                           root/'rows.parquet')
            groups = [{'field':'kind','top':1}, {'field':'kind','top':8},
                      {'field':'kind','categories':[{'values':'c'}]}]
            spec = dict(dimension='age', chart_type='profile_mix', aggregation='count', limit=250,
                        panel=dict(type='profile_mix', key='id', scope='', breaks='25,45,66', groups=groups))
            rows = aggregate_parquet(root,spec,None)['rows']
            self.assertEqual(sum(r['value'] for r in rows if r['series']=='0:A,B'),2)
            self.assertEqual(sum(r['value'] for r in rows if r['series']=='0*'),2)
            self.assertTrue(any(r['series']=='1~' and r['dimension']=='2' for r in rows))
            self.assertTrue(any(r['series']=='2#0' and r['dimension']=='3' for r in rows))
            for op,value,expected in [('profile_set','[null]',1),('profile_exclude','["A,B"]',2)]:
                spec['filters']=[dict(column='kind',operator=op,value=value)]
                rows=aggregate_parquet(root,spec,None)['rows']
                self.assertEqual(sum(r['value'] for r in rows if r['series'].startswith('1')),expected)
