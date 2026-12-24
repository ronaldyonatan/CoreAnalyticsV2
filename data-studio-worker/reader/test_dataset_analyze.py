import datetime
import tempfile
import unittest
from pathlib import Path

import pyarrow as pa
import pyarrow.parquet as pq

from dataset_analyze import analyze, TooWide


class AnalyzeTest(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        path = Path(folder.name)/'test.parquet'
        columns = {'Branch':['A','A','B',None], 'Dept':['X','Y','X','X'],
                   'Date':[datetime.date(y,2,1) for y in [2025,2026,2026,2025]],
                   'Amount':[10,30,80,None],'Item':[1,1,2,3]}
        pq.write_table(pa.table(columns),path)
        self.schema = dict(fields=[dict(name=n,type=t) for n,t in zip(columns,['string','string','date','integer','integer'])])
        self.groups = [(path,0,0,4)]
        self.spec = dict(mode='pivot',filters=[],rows=[dict(name=n,unit='raw') for n in ('Branch','Dept')],
                         columns=[dict(name='Date',unit='year')],
                         values=[dict(name='Amount',agg='sum'),dict(name='Amount',agg='avg'),dict(name='Item',agg='distinct')])

    def query(self,**kwargs):
        return analyze(self.schema,self.groups,4,dict(self.spec,**kwargs))

    def test_profile_detail_scope(self):
        def detail(op, value, scope=None):
            return self.query(mode='sheet', fields=['Dept'], sort=None, page=1, scope=scope or [],
                              filters=[dict(name='Branch', op=op, value=value)])
        self.assertEqual(detail('profile_in','a')['matched'],2)
        self.assertEqual(detail('profile_rest','A')['matched'],2)
        self.assertEqual(detail('profile_in','a',[dict(name='Dept',value='Y')])['rows'],[['Y']])
        self.assertEqual(self.query(filters=[dict(name='Amount',op='profile_band',value='1:15,40,90')])['matched'],1)

    def test_rollups(self):
        p=self.query()
        self.assertEqual(p['columnKeys'],[['2025-01-01'],['2026-01-01'],[]])
        self.assertIn([None],p['rowKeys'])
        self.assertEqual(p['cells'][p['rowKeys'].index(['A'])][-1],['40','20.0','1'])
        self.assertEqual(p['cells'][-1][-1],['120','40.0','3'])
        self.assertEqual(p['cells'][-1][1],['110','55.0','2'])
        self.assertEqual(self.query(rows=[],columns=[],values=[dict(name=None,agg='count')])['cells'],[[['4']]])

    def test_sheet(self):
        result=self.query(mode='sheet',fields=['Branch','Amount'],sort=dict(name='Amount',dir='desc'),
                          filters=[dict(name='Date',op='gte',value='2026-01-01')],page=1)
        self.assertEqual(result['matched'],2)
        self.assertEqual(result['rows'],[['B','80'],['A','30']])
        self.assertEqual(self.query(filters=[dict(name='Date',op='year',value='2026')])['matched'],2)
        self.assertEqual(self.query(filters=[dict(name='Dept',op='eq',value="X' OR 1=1")])['matched'],0)

    def test_calendar_window_and_drill(self):
        filters = [dict(name='Date',op='year',value='2026')]
        comparison = dict(name='Date',unit='year',period='')
        p=self.query(filters=filters,compare=comparison)
        self.assertEqual(p['matched'],2)
        self.assertEqual(p['comparison']['windows'][0],dict(start='2025-01-01',end='2025-02-01'))
        self.assertTrue(p['comparison']['partial'])
        # Both distinct item IDs count, including the row whose amount is NULL.
        self.assertEqual(p['cells'][-1],[['10','10.0','2'],['110','55.0','2']])
        self.assertIsNone(p['cells'][p['rowKeys'].index(['B'])][0])
        scope=[dict(name='Date',value='2026-01-01',end='2026-02-01'),dict(name='Branch',value='B')]
        page=self.query(mode='sheet',scope=scope,fields=['Amount'],sort=None,page=1)
        self.assertEqual(page['rows'],[['80']])
        self.assertEqual(self.query(scope=[dict(name='Branch',value=None)])['matched'],1)
        self.assertEqual(self.query(scope=[dict(name='Branch',value='')])['matched'],0)
        with self.assertRaises(ValueError):
            self.query(compare=dict(comparison,period='2023-01-01'))

    def test_calendar_boundaries(self):
        path=self.groups[0][0]
        dates=['2023-12-01','2024-01-31','2024-02-29','2024-03-01','2024-04-15']
        pq.write_table(pa.table({'Date':[datetime.date.fromisoformat(d) for d in dates]}),path)
        def compare(unit,period):
            d=dict(name='Date',unit=unit)
            return analyze(dict(fields=[dict(name='Date',type='date')]),self.groups,5,
                           dict(mode='pivot',rows=[],columns=[d],values=[dict(name=None,agg='count')],
                                compare=dict(d,period=period),filters=[]))
        p=compare('month','2024-02-01')
        self.assertEqual(p['comparison']['windows'][0]['end'],'2024-01-31')
        self.assertEqual(p['cells'],[[['1'],['1']]])
        self.assertEqual(compare('month','2024-01-01')['columnKeys'][0],['2023-12-01'])
        self.assertEqual(compare('quarter','2024-01-01')['cells'],[[['1'],['3']]])
        self.assertEqual(compare('quarter','')['comparison']['windows'][0]['end'],'2024-01-15')
        self.assertIsNone(compare('year','')['cells'][0][0])

    def test_invalid(self):
        for patch in [dict(columns=[dict(name='Missing',unit='raw')]),
                      dict(rows=[dict(name='Branch',unit='year')]),
                      dict(values=[dict(name='Amount',agg='unknown')]),
                      dict(values=[dict(name='Dept',agg='sum')]),
                      dict(mode='sheet',fields=['Amount'],sort=None,page=0)]:
            with self.assertRaises(ValueError):
                self.query(**patch)

    def test_limit(self):
        path=self.groups[0][0]
        pq.write_table(pa.table({'Item':list(range(401))}),path)
        with self.assertRaises(TooWide):
            analyze(dict(fields=[dict(name='Item',type='integer')]),self.groups,401,
                    dict(mode='pivot',filters=[],rows=[dict(name='Item',unit='raw')],columns=[],values=[dict(name=None,agg='count')]))


if __name__=='__main__':
    unittest.main()
