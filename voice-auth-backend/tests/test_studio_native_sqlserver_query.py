import hashlib
import hmac
import json
import unittest
from unittest.mock import patch
from uuid import UUID

from app.services import studio_native_sqlserver_query as query_service

ACTOR, DATASET, CONNECTION = (str(UUID(int=i)) for i in (1, 2, 3))
QUERY = 'SELECT a.*, b.name FROM dbo.a a LEFT JOIN dbo.b b ON a.id=b.id'


class NativeSQLQueryMetadataTests(unittest.TestCase):
    def test_signed_request_contains_query_only_in_private_payload(self):
        with patch.object(query_service, '_key', return_value=b'x' * 32), \
             patch.object(query_service, 'identity_connect') as connect:
            conn = connect.return_value.__enter__.return_value
            conn.execute.return_value.fetchone.return_value = ({'success': True, 'data': {'dataset_id': DATASET}},)
            result = query_service.create(ACTOR, DATASET, CONNECTION, 2, ' Test ', '', QUERY)
        self.assertTrue(result['success'])
        sql, params = conn.execute.call_args.args
        self.assertNotIn(QUERY, sql)
        actor, dataset, epoch, nonce, payload, signature = params
        self.assertEqual(json.loads(payload)['query'], QUERY)
        message = f'studio-native-query-create-v1|{actor}|DATASET|{dataset}|{epoch}|{nonce}|{payload}'
        self.assertEqual(signature, hmac.new(b'x' * 32, message.encode(), hashlib.sha256).hexdigest())

    def test_invalid_query_is_rejected_before_database_access(self):
        with patch.object(query_service, 'identity_connect') as connect:
            with self.assertRaises(ValueError):
                query_service.create(ACTOR, DATASET, CONNECTION, 2, 'Test', '', 'DELETE FROM dbo.a')
        connect.assert_not_called()

    def test_invalid_connection_version_is_rejected(self):
        with patch.object(query_service, 'identity_connect') as connect:
            with self.assertRaises(ValueError):
                query_service.create(ACTOR, DATASET, CONNECTION, True, 'Test', '', QUERY)
        connect.assert_not_called()


if __name__ == '__main__':
    unittest.main()
