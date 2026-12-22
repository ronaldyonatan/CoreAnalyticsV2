"""Exercise the real saved-view SQL inside a rollback-only Docker Desktop transaction.
Run inside local voice-auth with ANALYSIS_TEST_OWNER, ANALYSIS_TEST_VIEWER and
ANALYSIS_TEST_DATASET set to local IDs. No source permissions are issued.
"""
import os
import unittest
from contextlib import nullcontext
from unittest.mock import patch

from app.services import saved_analysis as views
from app.services.dataset_analyze import enabled
from app.services.identity_pg_connection import identity_connect
from app.services.studio_pipelines import PipelineError


class SavedAnalysisTest(unittest.TestCase):
    def setUp(self):
        self.meta = dict(version='local', fields=[dict(name='Amount',type='integer'),
                          dict(name='TransactionDate', type='date'), dict(name='HealthcareName', type='string')])
        self.view = dict(mode='pivot', ranking='rank', measure=0, share='column',
                         pinned=True, totals=True, subtotals=True, config=dict(
                             rows=[dict(name='HealthcareName',unit='raw')],
                             columns=[dict(name='TransactionDate',unit='year')],
                             fields=['Amount'], page=1, sort=None, filters=[],
                             values=[dict(name='Amount',agg='sum')],
                             compare=dict(name='TransactionDate', unit='year',period='')))

    def test_definition_only(self):
        views.check_settings(self.view,self.meta)
        for extra in [dict(cells=[[1]]), dict(mode='sql'), dict(measure=-1),
                      dict(config=dict(self.view['config'], fields=['missing']))]:
            with self.assertRaises(PipelineError):
                views.check_settings(dict(self.view,**extra), self.meta)

    def test_pivot_chart_settings(self):
        chart = dict(kind='progress', tableRatio=0.4125, visible=True, fieldsOpen=False,
                     settingsOpen=True, column=['2026-01-01'], target=1000)
        views.check_settings(dict(self.view, chart=chart), self.meta)
        for patch_data in [dict(kind='filter_date'),dict(kind='invalid'),dict(tableRatio=0),
                           dict(tableRatio=1.1),dict(tableRatio=True),dict(tableRatio='57%'),
                           dict(visible=1),dict(column=[1]),dict(column=['a','b']),
                           dict(target=-2),dict(target=True),dict(sql='SELECT 1'),dict(rows=[])]:
            with self.subTest(patch_data=patch_data), self.assertRaises(PipelineError):
                views.check_settings(dict(self.view,chart={**chart,**patch_data}),self.meta)
        with self.assertRaises(PipelineError):
            views.check_settings(dict(self.view,mode='sheet',chart=chart), self.meta)

    def test_denied_before_read(self):
        with patch.object(views,'execute',side_effect=PermissionError), patch.object(views,'identity_connect') as db:
            with self.assertRaises(PermissionError):
                views.command('someone','stored','source',dict(action='list'))
            db.assert_not_called()

    @unittest.skipUnless(enabled() and all(os.getenv('ANALYSIS_TEST_'+key)
                         for key in ('OWNER','VIEWER','DATASET')), 'requires local Docker fixture')
    def test_sharing(self):
        owner,viewer,dataset = (views.identifier(os.environ['ANALYSIS_TEST_'+key])
                                for key in ('OWNER','VIEWER','DATASET'))
        self.assertNotEqual(owner,viewer)
        form = dict(title='Test Analysis',view=self.view,version='local')

        def call(actor, op, **fields):
            return views.command(actor, 'stored', dataset, dict(action=op,**fields))

        with identity_connect(application_name='test_saved_analysis') as db:
            db.execute('SET TRANSACTION READ WRITE')
            with patch.object(views,'identity_connect',return_value=nullcontext(db)), \
                 patch.object(views,'execute',return_value=self.meta):
                try:
                    doc = call(owner,'save',**form)
                    self.assertEqual(call(owner,'open',**doc),self.view)
                    self.view['chart'] = dict(kind='line', tableRatio=0.42, visible=True,
                                              fieldsOpen=True, settingsOpen=False)
                    updated = call(owner,'save',**form,**doc)
                    self.assertEqual(call(owner,'open',**updated),self.view)
                    with self.assertRaisesRegex(PipelineError,'ANALYZE_CONFLICT'):
                        call(owner,'save',**form,**doc)
                    with self.assertRaises(PermissionError):
                        call(viewer,'open',**updated)
                    users=call(owner,'grant',user=viewer,**updated)
                    self.assertTrue(any(u['id']==viewer and u['shared'] for u in users))
                    self.assertEqual(call(viewer,'open',**updated),self.view)
                    self.assertTrue(any(i['id']==updated['id'] and not i['mine'] for i in call(viewer,'list')))
                    for op in ('delete','people','save'):
                        with self.assertRaises(PermissionError):
                            call(viewer,op,**form,**updated)
                    call(owner,'revoke',user=viewer,**updated)
                    with self.assertRaises(PermissionError):
                        call(viewer,'open',**updated)
                    call(owner,'delete',**updated)
                    with self.assertRaises(PermissionError):
                        call(owner,'open',**updated)
                finally:
                    db.rollback()


if __name__=='__main__':
    unittest.main()
