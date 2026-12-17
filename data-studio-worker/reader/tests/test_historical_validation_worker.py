import unittest
from contextlib import contextmanager
from types import SimpleNamespace
from unittest.mock import patch
from historical_validation_worker import process_one

class Store:
    def __init__(self, job, accept=True): self.job=job; self.completed=[]; self.failed=[]; self.accept=accept; self.audit=None; self.discarded=[]
    def claim(self): job=self.job;self.job=None;return job
    @contextmanager
    def pinned_artifacts(self,job): yield ('approved','candidate')
    @contextmanager
    def staged_audit(self,job):
        self.audit=SimpleNamespace(path='/private/staged.parquet',attached=False)
        yield self.audit
    def build_review(self,job,active,candidate,audit): return {'counts':{'added':1,'removed':0,'changed':2}}
    def discard_review(self,review): self.discarded.append(review)
    def complete(self,job,counts,audit,review):
        self.completed.append((job,counts))
        return self.accept
    def fail(self,job,error): self.failed.append((job,error))
    def setup_finish(self,job,ok): self.completed.append((job,ok));return ok

class HistoricalWorkerTests(unittest.TestCase):
    def test_empty_queue(self): self.assertFalse(process_one(Store(None)))
    def test_comparison_uses_pinned_approved_and_candidate(self):
        job={'keys':['source','id'],'date_column':'day','cutoff':'2026-12-10','generation':3}
        store=Store(job);counts={'added':1,'removed':0,'changed':2}
        with patch.object(store,'build_review',return_value={'counts':counts}) as compare:
            self.assertTrue(process_one(store))
        compare.assert_called_once_with(job,'approved','candidate','/private/staged.parquet')
        self.assertEqual(store.completed,[(job,counts)]);self.assertEqual(store.failed,[]);self.assertTrue(store.audit.attached)
    def test_replaced_candidate_never_attaches_audit(self):
        job={'keys':['id'],'date_column':'day','cutoff':'2026-12-10','generation':3};store=Store(job,accept=False)
        with patch.object(store,'build_review',return_value={'counts':{'added':1,'removed':0,'changed':0}}):
            self.assertTrue(process_one(store))
        self.assertFalse(store.audit.attached);self.assertEqual(len(store.discarded),1)
    def test_incomplete_or_failed_scan_never_promotes(self):
        job={'keys':['id'],'date_column':'day','cutoff':'2026-12-10','generation':3};store=Store(job)
        with patch.object(store,'build_review',side_effect=ValueError('VALIDATION_SNAPSHOT_INCOMPLETE')):
            self.assertTrue(process_one(store))
        self.assertEqual(store.completed,[]);self.assertEqual(store.failed,[(job,'ValueError')])

    def test_setup_only_finishes_when_baseline_passes_key_check(self):
        job={'mode':'setup','keys':['id'],'date_column':'day','cutoff':'2026-12-10','generation':0};store=Store(job)
        with self.assertLogs('historical_validation', level='ERROR') as logs, patch(
                'historical_validation_worker.compare_historical',side_effect=ValueError('VALIDATION_DUPLICATE_KEY')):
            self.assertTrue(process_one(store))
        self.assertIn('stage=baseline code=VALIDATION_DUPLICATE_KEY', logs.output[0])
        self.assertEqual(store.completed,[(job,False)])
        self.assertEqual(store.failed,[])

    def test_setup_does_not_log_untrusted_errors(self):
        job={'mode':'setup','generation':1}
        store=Store(job)
        with self.assertLogs('historical_validation', level='ERROR') as logs, patch.object(
                store,'pinned_artifacts',side_effect=ValueError('VALIDATION_PRIVATE_ROW')):
            self.assertTrue(process_one(store))
        self.assertIn('stage=snapshot code=ValueError', logs.output[0])
        self.assertNotIn('PRIVATE_ROW', str(logs.output))
        self.assertEqual(store.completed,[(job,False)])

    def test_rejected_setup_is_logged_without_retry(self):
        job={'mode':'setup','keys':['id'],'date_column':'day','cutoff':'2026-12-10','generation':1}
        store=Store(job)
        with self.assertLogs('historical_validation', level='WARNING') as logs, patch(
                'historical_validation_worker.compare_historical'), patch.object(
                store,'setup_finish',return_value=False) as finish:
            self.assertTrue(process_one(store))
        finish.assert_called_once_with(job,True)
        self.assertIn('stage=activation', logs.output[0])

if __name__=='__main__':unittest.main()
