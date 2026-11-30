import unittest
import uuid
from unittest.mock import Mock

from app.services.studio_pipeline_pg_worker import PipelinePgWorker
from app.services.studio_pipelines import PipelineError
from tests.test_studio_pipelines import document


class PipelinePgWorkerTests(unittest.TestCase):
    def setUp(self):
        self.worker, self.actor, self.run, self.pipeline = (str(uuid.uuid4()) for _ in range(4))
        self.conn = Mock()
        self.conn.__enter__ = Mock(return_value=self.conn)
        self.conn.__exit__ = Mock(return_value=False)
        self.store = PipelinePgWorker(lambda: self.conn)
        self.rows = []

        def execute(sql, params):
            return Mock(fetchone=Mock(return_value=self.rows.pop(0)))
        self.conn.execute.side_effect = execute

    def test_claim_recovery_heartbeat_and_completion(self):
        self.rows = [(self.run, 2, self.actor, self.pipeline, 1), (document(),), (False,), ("SUCCEEDED",)]
        job = self.store.claim(self.worker)
        self.assertTrue(job["is_recovery"])
        self.assertEqual(job["pipeline_id"], self.pipeline)
        self.assertEqual(self.store.heartbeat(self.worker, self.run), {"cancel_requested": False})
        self.assertEqual(self.store.complete(self.worker, self.run, "SUCCEEDED", []), {"status":"SUCCEEDED"})
        with self.assertRaisesRegex(PipelineError, "PIPELINE_LEASE_LOST"):
            self.store.heartbeat(self.worker, self.run)

    def test_worker_cannot_heartbeat_another_workers_lease(self):
        self.rows = [(self.run, 1, self.actor, self.pipeline, 1), (document(),)]
        self.store.claim(self.worker)
        with self.assertRaisesRegex(PipelineError, "PIPELINE_LEASE_LOST"):
            self.store.heartbeat(str(uuid.uuid4()), self.run)
        self.assertEqual(self.conn.execute.call_count, 2)

    def test_draft_job_fails_under_its_lease(self):
        draft = {**document(), "graph": None}
        self.rows = [None, (self.run, 1, self.actor, self.pipeline, 1), (draft,), ("FAILED",)]
        with self.assertRaisesRegex(PipelineError, "PIPELINE_NOT_READY"):
            self.store.claim(self.worker)
        sql, params = self.conn.execute.call_args.args
        self.assertIn("c1_pipeline_complete", sql)
        self.assertEqual(params[3:], ("FAILED", None, "PIPELINE_NOT_READY"))

    def test_direct_source_lookup_is_fenced_by_worker_and_generation(self):
        dataset = str(uuid.uuid4())
        self.rows = [(self.run, 4, self.actor, self.pipeline, 1), (document(),),
                     ({'success':True,'data':{'dataset_version':1,'connection_version':2}},),
                     ({'success':True,'target':{},'nonce_hex':'aa','ciphertext_hex':'bb'},)]
        self.store.claim(self.worker)
        metadata = self.store.direct_source(self.worker,self.run,dataset)
        self.assertEqual(metadata['connection_version'],2)
        envelope = self.store.direct_source_target(self.worker,self.run,dataset,1,2)
        self.assertEqual(envelope['ciphertext_hex'],'bb')
        self.assertEqual(self.conn.execute.call_args.args[1],(self.run,self.worker,4,dataset,1,2))
        with self.assertRaisesRegex(PipelineError,'PIPELINE_LEASE_LOST'):
            self.store.direct_source(str(uuid.uuid4()),self.run,dataset)
        with self.assertRaisesRegex(PipelineError,'PIPELINE_VERSION_INVALID'):
            self.store.direct_source_target(self.worker,self.run,dataset,True,2)

    def test_direct_source_denial_never_returns_metadata(self):
        dataset = str(uuid.uuid4())
        self.rows = [(self.run, 1, self.actor, self.pipeline, 1), (document(),),
                     ({'success':False,'data':{'secret':'must-not-return'}},)]
        self.store.claim(self.worker)
        with self.assertRaises(PermissionError):
            self.store.direct_source(self.worker,self.run,dataset)

    def test_changed_source_version_is_denied_before_output_registration(self):
        dataset = str(uuid.uuid4())
        self.rows = [(self.run, 1, self.actor, self.pipeline, 1), (document(),),
                     ({'success':True,'data':{'dataset_version':1,'connection_version':2}},),
                     (True,), ({'success':True,'data':{'dataset_version':1,'connection_version':3}},)]
        self.store.claim(self.worker)
        self.store.direct_source(self.worker,self.run,dataset)
        with self.assertRaises(PermissionError):
            self.store.authorize_pipeline(self.actor,self.pipeline,self.run,self.worker)

    def test_dispatcher_releases_local_claim_when_finalization_is_unavailable(self):
        from tempfile import TemporaryDirectory
        from app.services.studio_dispatcher import Dispatcher

        second = str(uuid.uuid4())
        self.rows = [
            None, (self.run, 1, self.actor, self.pipeline, 1), (document(),),
            RuntimeError("database unavailable"),
            None, (second, 1, self.actor, self.pipeline, 1), (document(),), ("FAILED",),
        ]

        def execute(_sql, _params):
            value = self.rows.pop(0)
            if isinstance(value, Exception):
                raise value
            return Mock(fetchone=Mock(return_value=value))

        self.conn.execute.side_effect = execute
        with TemporaryDirectory() as directory:
            def deny(*_):
                raise PermissionError("DATA_STUDIO_FORBIDDEN")

            dispatcher = Dispatcher(self.store, directory, authorize_owner=deny)
            dispatcher.worker_id = self.worker
            self.assertTrue(dispatcher.once())
            self.assertTrue(dispatcher.once())
        self.assertEqual(self.rows, [])
