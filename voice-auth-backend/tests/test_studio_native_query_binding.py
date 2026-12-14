import hashlib
import unittest
from types import SimpleNamespace
from unittest.mock import patch

from app.connectors.sqlserver import SqlServerTarget
from app.services.studio_batch_bindings import bind_stored_ingest

DATASET = '33333333-3333-4333-8333-333333333333'
RUN = '44444444-4444-4444-8444-444444444444'
CONNECTION = '22222222-2222-4222-8222-222222222222'
GRAPH = {'sources': [{'id': 'source', 'kind': 'dataset', 'dataset_id': DATASET}], 'nodes': [],
         'outputs': [{'id': 'output', 'name': 'Dataset', 'input': {'node': 'source', 'port': 'main'}}]}
QUERY = 'SELECT a.*, b.name FROM dbo.a a LEFT JOIN dbo.b b ON a.id=b.id;'
TARGET = SqlServerTarget('db.example', 1433, 'BI', 'readonly', 'fixture')


def metadata(query=QUERY):
    return {DATASET: {'access_mode': 'STORED', 'source_kind': 'QUERY', 'connection_id': CONNECTION,
            'row_policy_enabled': False, 'query_text': query,
            'query_digest': hashlib.sha256(query.encode()).hexdigest()}}


def connector():
    return SimpleNamespace(validate_target=lambda _: ('host', '10.0.0.1'),
        bind_source=lambda source, fields, target, validate: {'id': source['id'], 'kind': 'sqlserver',
            'schema': fields['source_schema'], 'table': fields['source_name'], 'username': target.username,
            'password': target.password})


class NativeQueryBindingTests(unittest.TestCase):
    def test_leased_join_is_bound_to_the_connection_identity(self):
        with patch('app.services.studio_batch_bindings.resolve', return_value=connector()), \
             patch('app.services.studio_local_sqlserver_query.verify_local_base_tables'):
            request = bind_stored_ingest('actor', RUN, GRAPH, metadata(), lambda *_: TARGET, leased=True)
        source = request['sources'][0]
        self.assertEqual(source['kind'], 'sqlserver_query')
        self.assertEqual(source['identity_mode'], 'connection')
        self.assertEqual(source['execution_login'], 'readonly')
        self.assertEqual(source['query'], QUERY[:-1])
        self.assertNotIn('schema', source)

    def test_unleased_query_is_rejected(self):
        with self.assertRaisesRegex(ValueError, 'INGEST_QUERY_SOURCE_NOT_READY'):
            bind_stored_ingest('actor', RUN, GRAPH, metadata(), lambda *_: TARGET)

    def test_changed_query_digest_and_privileged_identity_are_rejected(self):
        changed = metadata()
        changed[DATASET]['query_text'] += ' '
        with patch('app.services.studio_batch_bindings.resolve', return_value=connector()):
            with self.assertRaisesRegex(ValueError, 'INGEST_BIND_FAILED'):
                bind_stored_ingest('actor', RUN, GRAPH, changed, lambda *_: TARGET, leased=True)
            with self.assertRaisesRegex(ValueError, 'QUERY_EXECUTION_LOGIN_INVALID'):
                bind_stored_ingest('actor', RUN, GRAPH, metadata(),
                    lambda *_: SqlServerTarget('db.example', 1433, 'BI', 'sa', 'fixture'), leased=True)


if __name__ == '__main__':
    unittest.main()
