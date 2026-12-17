"""Offline preflight checks. Run with the release reader and its OSS SDK."""
import fnmatch
import io
import runpy
import unittest
from contextlib import redirect_stderr
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import Mock

import alibabacloud_oss_v2 as oss
from oss_parquet_storage import OssStorage

module = runpy.run_path(str(Path(__file__).with_name('probe-oss-131.py')))
probe = module['probe_storage']


def denied(operation, code='AccessDenied'):
    cause = oss.exceptions.ServiceError(status_code=403, code=code, request_id='abc123',
                                        message='PRIVATE', request_target='PRIVATE', ec='PRIVATE', timestamp='PRIVATE')
    return oss.exceptions.OperationError(name=operation, error=cause)


class ProbeTest(unittest.TestCase):
    def setUp(self):
        self.client = Mock()
        self.store = OssStorage(oss, self.client, 'test-bucket', 'test')
        self.client.get_object.side_effect = lambda req: SimpleNamespace(
            body=SimpleNamespace(iter_bytes=lambda: [self.client.put_object.call_args.args[0].body],
                                 close=lambda: None))
        self.log = io.StringIO()

    def run_probe(self, expected):
        with redirect_stderr(self.log):
            self.assertEqual(probe(self.store), expected)
        self.assertNotIn('PRIVATE', self.log.getvalue())

    def test_only_deletes_own_objects(self):
        self.run_probe('ok')
        keys = [call.args[0].key for call in self.client.put_object.call_args_list]
        self.assertEqual(keys, [call.args[0].key for call in self.client.delete_object.call_args_list])
        self.assertTrue(keys[0].endswith('/audit.parquet'))
        self.assertTrue(keys[1].endswith('/output-0/part-probe.parquet'))

    def test_put_failure_is_fatal_and_does_not_delete(self):
        self.client.put_object.side_effect = denied('PutObject')
        self.run_probe('failed')
        self.client.delete_object.assert_not_called()
        self.assertIn('PutObject gagal', self.log.getvalue())
        self.assertIn('request_id=abc123', self.log.getvalue())

    def test_read_failure_not_masked_by_cleanup(self):
        self.client.get_object.side_effect = denied('GetObject')
        self.client.delete_object.side_effect = denied('DeleteObject')
        self.run_probe('failed')
        self.assertIn('GetObject gagal', self.log.getvalue())
        self.assertIn('DeleteObject gagal', self.log.getvalue())

    def test_wrong_bytes_are_fatal(self):
        self.client.get_object.side_effect = None
        self.client.get_object.return_value.body.iter_bytes.return_value = [b'PRIVATE']
        self.client.delete_object.side_effect = denied('DeleteObject')
        self.run_probe('failed')

    def test_immutable_audit_with_candidate_cleanup(self):
        self.client.delete_object.side_effect = [denied('DeleteObject'), None]
        self.run_probe('ok')

    def test_denied_candidate_cleanup_is_distinct(self):
        self.client.delete_object.side_effect = denied('DeleteObject')
        self.run_probe('delete-denied')
        self.assertEqual(self.client.get_object.call_count, 2)

    def test_other_403_is_fatal(self):
        self.client.delete_object.side_effect = [None, denied('DeleteObject', 'SignatureDoesNotMatch')]
        self.run_probe('failed')

    def test_release_stops_before_audit_if_candidate_cleanup_denied(self):
        self.client.delete_object.side_effect = denied('DeleteObject')
        with redirect_stderr(self.log):
            self.assertEqual(module['probe_release_134'](self.store), 'delete-denied')
        self.assertEqual(self.client.put_object.call_count, 1)
        key = self.client.put_object.call_args.args[0].key
        self.assertTrue(key.endswith('/output-0/part-probe.parquet'))
        self.assertTrue(key.startswith('test/_candidates/'))
        self.assertIn(key,self.log.getvalue())
        self.assertNotIn('_preflight', key)
        self.assertNotIn('PRIVATE', self.log.getvalue())

    def test_release_policy_scopes(self):
        env = dict(STUDIO_PARQUET_STORAGE='oss', STUDIO_PARQUET_OSS_BUCKET='test-bucket',
                   STUDIO_PARQUET_OSS_PREFIX='test')
        policy = module['delete_policy'](env)['Statement'][0]
        self.assertEqual(policy['Action'], ['oss:DeleteObject'])
        def allowed(key):
            return any(fnmatch.fnmatchcase('acs:oss:*:*:test-bucket/'+key, p) for p in policy['Resource'])
        with redirect_stderr(self.log):
            self.assertEqual(module['probe_release_134'](self.store), 'ok')
        keys = [c.args[0].key for c in self.client.delete_object.call_args_list]
        self.assertEqual(keys, [c.args[0].key for c in self.client.put_object.call_args_list])
        self.assertTrue(keys[1].startswith('test/_candidates/') and keys[1].endswith('/manifest.json'))
        self.assertTrue(keys[2].startswith('test/_preflight/134/'))
        for key in [*keys, 'test/_preflight/134/run/manifest.json']:
            self.assertTrue(allowed(key))
        for key in ['test/run/manifest.json', 'test/run/audit.parquet', 'test/run/id/output-0/part-0.parquet',
                    'test/_candidates_backup/run/manifest.json','other/run/id/output-0/part-0.parquet']:
            self.assertFalse(allowed(key))
        for prefix in ('', 'test/*', 'test/', '../test'):
            with self.assertRaises(SystemExit):
                module['delete_policy'](dict(env, STUDIO_PARQUET_OSS_PREFIX=prefix))


if __name__ == '__main__':
    unittest.main()
