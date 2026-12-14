import tempfile
import unittest
from historical_validation_main import configuration, oss_configuration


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


    def test_oss_requires_explicit_mode_tls_and_private_scratch(self):
        with tempfile.TemporaryDirectory() as root, tempfile.TemporaryDirectory() as audit, tempfile.NamedTemporaryFile() as ca:
            env={'STUDIO_HISTORICAL_MODE':'oss','STUDIO_PARQUET_STORAGE':'oss',
                 'C1_PIPELINE_WORKER_HOST':'pg.example.test','C1_PIPELINE_WORKER_PORT':'5432',
                 'C1_PIPELINE_WORKER_PASSWORD':'test-only','C1_PIPELINE_WORKER_SSLROOTCERT':ca.name,
                 'STUDIO_BATCH_STORAGE_ROOT':root,'STUDIO_HISTORICAL_AUDIT_ROOT':audit}
            options,_,_=oss_configuration(env,object())
            self.assertEqual(options['sslmode'],'verify-full')
            for key in ('STUDIO_HISTORICAL_MODE','STUDIO_PARQUET_STORAGE','C1_PIPELINE_WORKER_SSLROOTCERT'):
                with self.subTest(key=key), self.assertRaises(ValueError):
                    oss_configuration({**env,key:''},object())
            with self.assertRaises(ValueError):
                oss_configuration({**env,'STUDIO_HISTORICAL_VALIDATION_LOCAL':'YES_LOCAL_ONLY'},object())


if __name__=='__main__': unittest.main()
