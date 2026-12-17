import tempfile
import unittest
from unittest.mock import Mock

from app.services.studio_native_pipeline_worker_main import configuration, check_privileges, WORKER_ROLE, FUNCTIONS


class WorkerConfigurationTests(unittest.TestCase):
    def test_configuration_restricts_host_and_requires_explicit_enable(self):
        with tempfile.TemporaryDirectory() as directory:
            env = {'C1_PIPELINE_WORKER_ENABLED':'YES_LOCAL_ONLY', 'C1_PIPELINE_WORKER_PASSWORD':'secret',
                   'STUDIO_BATCH_STORAGE_ROOT':directory}
            options, root = configuration(env)
            self.assertEqual(options['user'], WORKER_ROLE)
            self.assertEqual(str(root), directory)
            for changes in ({'C1_PIPELINE_WORKER_ENABLED':'NO'}, {'C1_PIPELINE_WORKER_HOST':'172.16.0.1'},
                            {'C1_PIPELINE_WORKER_PORT':'0'}, {'C1_PIPELINE_WORKER_PASSWORD':''},
                            {'STUDIO_BATCH_STORAGE_ROOT':'relative'}):
                with self.subTest(changes=changes), self.assertRaises(ValueError):
                    configuration({**env, **changes})

    def test_preflight_rejects_unexpected_role_and_excess_grants(self):
        conn = Mock()
        good = ('coreanalytics',WORKER_ROLE,WORKER_ROLE,True,False,False,False,False)
        def exercise(rows):
            conn.execute.side_effect = [Mock(fetchone=Mock(return_value=row)) for row in rows]
            check_privileges(conn)
        exercise([good] + [(False,)]*6 + [(True,)]*len(FUNCTIONS) + [(False,)])
        for rows in ([('coreanalytics','postgres','postgres',True,True,False,False,False)],
                     [good,(True,)], [good,(False,),(True,)], [good]+[(False,)]*6+[(False,)],
                     [good]+[(False,)]*6+[(True,)]*len(FUNCTIONS)+[(True,)]):
            with self.subTest(rows=rows), self.assertRaises(RuntimeError):
                exercise(rows)

    def test_direct_mode_requires_lease_bound_source_and_ingest_claim_grants(self):
        conn = Mock()
        good = ('coreanalytics',WORKER_ROLE,WORKER_ROLE,True,False,False,False,False)
        def exercise(rows):
            conn.execute.side_effect = [Mock(fetchone=Mock(return_value=row)) for row in rows]
            check_privileges(conn,direct_sources=True)
        # Membership plus five protected tables and both lease snapshots.
        restricted = [good] + [(False,)]*8
        exercise(restricted + [(True,)]*(len(FUNCTIONS)+5) + [(False,)])
        with self.assertRaisesRegex(RuntimeError,'PIPELINE_WORKER_FUNCTION_GRANT_MISSING'):
            exercise(restricted + [(True,)]*len(FUNCTIONS) + [(False,)])
        for index in (6, 7):
            with self.subTest(index=index), self.assertRaisesRegex(RuntimeError,'PIPELINE_WORKER_TABLE_PRIVILEGE_INVALID'):
                exercise([good] + [(False,)]*index + [(True,)])
