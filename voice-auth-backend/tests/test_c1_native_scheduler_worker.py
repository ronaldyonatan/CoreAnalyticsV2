import unittest
from unittest.mock import MagicMock
from app.services.studio_native_scheduler_worker import tick,preflight

class NativeSchedulerWorkerTests(unittest.TestCase):
    def test_tick_returns_only_well_formed_result(self):
        conn=MagicMock();conn.__enter__.return_value=conn
        conn.execute.return_value.fetchone.return_value=({'has_event':True,'result':'QUEUED'},)
        self.assertTrue(tick(lambda:conn)['has_event'])
        conn.execute.return_value.fetchone.return_value=({'has_event':'true'},)
        with self.assertRaisesRegex(RuntimeError,'SCHEDULER_RESPONSE_INVALID'):tick(lambda:conn)
    def test_preflight_requires_grant(self):
        from unittest.mock import patch
        conn=MagicMock();conn.__enter__.return_value=conn
        conn.execute.return_value.fetchone.return_value=(False,)
        with patch('app.services.studio_native_scheduler_worker.check_privileges'):
            with self.assertRaisesRegex(RuntimeError,'SCHEDULER_WORKER_GRANT_MISSING'):preflight(lambda:conn)
            results=[(True,),(False,),(False,)]
            conn.execute.side_effect=lambda *args:MagicMock(fetchone=MagicMock(return_value=results.pop(0)))
            preflight(lambda:conn)
