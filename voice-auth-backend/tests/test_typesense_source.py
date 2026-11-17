import json
import unittest
from unittest.mock import Mock, patch
from app.connectors import typesense_source as source
from app.connectors.typesense_adapter import TypesenseTarget
from app.services.studio_row_access_policy import RowRestriction


class TypesenseSourceTests(unittest.TestCase):
    def setUp(self):
        self.target = TypesenseTarget({}, 'secret-test-key')
        self.ref = {'schema': 'typesense', 'name': 'tracking', 'type': 'BASE TABLE'}
        self.client = Mock()
        self.client.schema.return_value = {'fields': [
            {'name': 'HealthcareID', 'type': 'string'},
            {'name': 'amount', 'type': 'int64'}, {'name': 'tags', 'type': 'string[]'}]}
        self.patch = patch.object(source, '_client', return_value=self.client)
        self.patch.start()
        self.addCleanup(self.patch.stop)

    def documents(self, docs, status=200):
        self.client.request.return_value = (status, '\n'.join(json.dumps(doc) for doc in docs).encode())

    def test_browse_collection_pagination_and_search(self):
        self.client.collections.return_value = [{'name': 'tracking_b'}, {'name': 'other'}, {'name': 'tracking_a'}]
        result = source.browse(self.target, 'TRACKING', 0, 1)
        self.assertEqual(result['items'], [{'schema': 'typesense', 'name': 'tracking_a', 'type': 'BASE TABLE'}])
        self.assertTrue(result['has_more'])

    def test_preview_page_and_omitted_nested_fields(self):
        self.documents([{'id': str(i).zfill(3), 'HealthcareID': '001', 'amount': i} for i in range(51)])
        result = source.preview(self.target, self.ref)
        self.assertEqual(len(result['rows']), 50)
        self.assertTrue(result['has_more'])
        self.assertEqual(result['omitted_columns'], 1)
        self.assertEqual(source.preview(self.target, self.ref, 2)['rows'], [['050', '001', '50']])
        self.client.request.assert_called_with('GET', '/collections/tracking/documents/export')

    def test_exact_row_access_before_pagination_and_distinct_values(self):
        docs = [{'id': str(i), 'HealthcareID': '001 ', 'amount': 9} for i in range(51)]
        docs += [{'id': 'yes', 'HealthcareID': '001', 'amount': 2}, {'id': 'case', 'HealthcareID': 'ABC', 'amount': 3}]
        self.documents(docs)
        policy = RowRestriction(True, 'HealthcareID', ('001', 'abc'))
        result = source.preview(self.target, self.ref, row_access=policy)
        self.assertEqual(result['rows'], [['yes', '001', '2']])
        self.assertFalse(result['has_more'])
        self.assertEqual(source.filter_values(self.target, self.ref, 'amount', '', 0, {}, row_access=policy)['values'], ['2'])
        self.assertEqual(source.preview(self.target, self.ref, row_access=RowRestriction(True, 'HealthcareID', ()))['rows'], [])

    def test_row_policy_missing_or_nontext_column_fails_closed(self):
        self.documents([{'id': 'x', 'HealthcareID': '001', 'amount': 1}])
        for policy in (RowRestriction(True, 'missing', ('001',)), RowRestriction(True, 'amount', ('1',))):
            with self.assertRaises(ValueError):
                source.preview(self.target, self.ref, row_access=policy)
        self.client.request.assert_not_called()

    def test_filter_nulls_and_numeric_sort_preserve_large_integers(self):
        self.documents([{'id': 'a', 'HealthcareID': '001', 'amount': 9007199254740993},
                        {'id': 'b', 'HealthcareID': '002', 'amount': 9007199254740992}, {'id': 'c'}])
        filtered = source.preview(self.target, self.ref, filters={'HealthcareID': {'mode': 'exclude', 'values': ['001']}})
        self.assertEqual([row[0] for row in filtered['rows']], ['b', 'c'])
        result = source.preview(self.target, self.ref, sort={'column': 'amount', 'direction': 'asc'})
        self.assertEqual([row[0] for row in result['rows']], ['c', 'b', 'a'])
        self.assertEqual(source.filter_values(self.target, self.ref, 'HealthcareID', '', 0, {})['values'], [None, '001', '002'])

    def test_export_denied_and_invalid_or_oversize_payload_never_returns_partial_rows(self):
        for status, raw, error in [(403, b'secret server detail', 'TYPESENSE_READ_ACCESS_DENIED'),
                                   (200, b'{bad json', 'TYPESENSE_RESPONSE_INVALID'),
                                   (200, b'x'*(source.MAX_BYTES+1), 'TYPESENSE_RESPONSE_LIMIT')]:
            self.client.request.return_value = status, raw
            with self.assertRaisesRegex(ValueError, error):
                source.preview(self.target, self.ref)
        self.documents([{'id': 'a'}, {'id': 'b'}])
        with patch.object(source, 'MAX_DOCUMENTS', 1), self.assertRaisesRegex(ValueError, 'TYPESENSE_DATASET_DOCUMENT_LIMIT'):
            source.preview(self.target, self.ref)

    def test_invalid_source_filter_and_sort_rejected(self):
        with self.assertRaisesRegex(ValueError, 'DATASET_SOURCE_INVALID'):
            source.object_exists(self.target, {**self.ref, 'schema': 'dbo'})
        self.documents([{'id': 'a'}])
        with self.assertRaisesRegex(ValueError, 'DATASET_FILTER_INVALID'):
            source.preview(self.target, self.ref, filters={'injected': {'mode': 'include', 'values': ['x']}})
        with self.assertRaisesRegex(ValueError, 'DATASET_SORT_INVALID'):
            source.preview(self.target, self.ref, sort={'column': 'id', 'direction': 'injected'})


if __name__ == '__main__':
    unittest.main()
