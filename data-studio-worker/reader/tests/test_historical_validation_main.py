import tempfile
import unittest
from historical_validation_main import configuration


class LocalWorkerConfigurationTests(unittest.TestCase):
    def test_explicit_local_only_and_private_audit_root(self):
        with tempfile.TemporaryDirectory() as root, tempfile.TemporaryDirectory() as audit:
            env={'STUDIO_HISTORICAL_VALIDATION_LOCAL':'YES_LOCAL_ONLY','C1_PIPELINE_WORKER_HOST':'postgres-db',
                 'C1_PIPELINE_WORKER_PASSWORD':'test-only','STUDIO_BATCH_STORAGE_ROOT':root,'STUDIO_HISTORICAL_AUDIT_ROOT':audit}
            options,_,_=configuration(env)
            self.assertEqual((options['host'],options['user']),('postgres-db','coreanalytics_pipeline_worker'))
            for changes in ({'C1_PIPELINE_WORKER_HOST':'192.167.10.5'}, {'STUDIO_PARQUET_STORAGE':'oss'},
                            {'C1_PIPELINE_WORKER_PORT':'5433'}, {'STUDIO_HISTORICAL_VALIDATION_LOCAL':'NO'}):
                with self.subTest(changes=changes), self.assertRaises(ValueError): configuration({**env,**changes})


if __name__=='__main__': unittest.main()
