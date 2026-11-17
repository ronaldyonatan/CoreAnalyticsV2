import json
import unittest
from unittest.mock import MagicMock, patch

from app.services import studio_row_access_metadata as metadata
from app.services.studio_row_access_policy import RowAccessPolicyError
from app.routes import studio_datasets_api as api
from flask import Flask

ACTOR='11111111-1111-4111-8111-111111111111'
DATASET='22222222-2222-4222-8222-222222222222'


class RowAccessMetadataTests(unittest.TestCase):
    def test_gateway_no_matching_configuration_preserves_dataset_access(self):
        from app.services.studio_row_access_policy import sql_predicate, reader_policy
        with patch.dict('os.environ', {'STUDIO_DATASET_ROW_ACCESS_ENABLED':'true'}, clear=True), \
             patch.object(metadata,'require_access') as access, \
             patch.object(metadata,'_call',return_value={'policy_json':'{"protected":false}'}):
            restriction=metadata.resolve_row_access(ACTOR,DATASET)
        access.assert_called_once_with(ACTOR,'DATASET',DATASET,'read')
        self.assertEqual(sql_predicate(restriction,[],'sqlserver'),(None,()))
        self.assertEqual(sql_predicate(restriction,[],'postgresql'),(None,()))
        self.assertIsNone(reader_policy(restriction,[]))

    def test_non_boolean_gateway_source_status_is_rejected(self):
        pipeline='33333333-3333-4333-8333-333333333333'
        for value in (None, 0.0, 1.0, 'false', '', [], {}):
            with self.subTest(value=value), \
                 patch.dict('os.environ', {'STUDIO_DATASET_ROW_ACCESS_ENABLED':'true'}, clear=True), \
                 patch.object(metadata,'require_access'), patch.object(metadata,'_call',return_value={'protected':value}):
                with self.assertRaisesRegex(RowAccessPolicyError,'ROW_ACCESS_LOOKUP_UNAVAILABLE'):
                    metadata.source_protected_for_pipeline(ACTOR,DATASET,pipeline,2)

    def test_malformed_gateway_success_is_rejected(self):
        response=MagicMock()
        client=MagicMock(url='http://example.invalid', timeout=1)
        client.session.post.return_value=response
        for value in (None, 1.0, '1', [], {}):
            response.json.return_value={'data':[{'success':value,'code':'DATASET_ROW_ACCESS_RESOLVED',
                'dataset_id':DATASET,'policy_json':'{"protected":false}'}]}
            with self.subTest(value=value), \
                 patch.dict('os.environ', {'STUDIO_DATASET_ROW_ACCESS_ENABLED':'true'}, clear=True), \
                 patch.object(metadata,'require_access'), patch.object(metadata,'_envelope',return_value={}), \
                 patch.object(metadata,'CoreApiClient',return_value=client):
                with self.assertRaisesRegex(RowAccessPolicyError,'ROW_ACCESS_LOOKUP_UNAVAILABLE'):
                    metadata.resolve_row_access(ACTOR,DATASET)

    def test_disabled_fails_closed_without_gateway_call(self):
        with patch.dict('os.environ', {}, clear=True), patch.object(metadata, 'CoreApiClient') as client:
            with self.assertRaisesRegex(RowAccessPolicyError, 'ROW_ACCESS_NOT_ENABLED'):
                metadata.resolve_row_access(ACTOR, DATASET)
        client.assert_not_called()

    def test_signed_response_is_bound_to_dataset(self):
        response=MagicMock()
        response.json.return_value={'data':[{'success':1,'code':'DATASET_ROW_ACCESS_RESOLVED','dataset_id':DATASET,
            'policy_json':json.dumps({'protected':True,'column':'HealthcareID','values':['MENTENG','KEDOYA']})}]}
        client=MagicMock(url='http://example.invalid', timeout=1)
        client.session.post.return_value=response
        with patch.dict('os.environ', {'STUDIO_DATASET_ROW_ACCESS_ENABLED':'true'}, clear=True), \
             patch.object(metadata, 'require_access') as access, patch.object(metadata, '_envelope', return_value={'signed':'opaque'}) as envelope, \
             patch.object(metadata, 'CoreApiClient', return_value=client):
            result=metadata.resolve_row_access(ACTOR,DATASET)
        self.assertEqual(result.allowed_values, ('MENTENG','KEDOYA'))
        access.assert_called_once_with(ACTOR,'DATASET',DATASET,'read')
        self.assertEqual(envelope.call_args.args[0]['Purpose'], 'DATASET_ROW_ACCESS_V1')
        self.assertEqual(client.session.post.call_args.kwargs['json']['Mode'],'CoreStudioDatasetRowAccess')

    def test_gateway_failure_never_becomes_unrestricted(self):
        client=MagicMock(url='http://example.invalid', timeout=1)
        client.session.post.side_effect=RuntimeError('sensitive upstream detail')
        with patch.dict('os.environ', {'STUDIO_DATASET_ROW_ACCESS_ENABLED':'true'}, clear=True), \
             patch.object(metadata, 'require_access'), patch.object(metadata, '_envelope', return_value={}), \
             patch.object(metadata, 'CoreApiClient', return_value=client):
            with self.assertRaisesRegex(RowAccessPolicyError, '^ROW_ACCESS_LOOKUP_UNAVAILABLE$'):
                metadata.resolve_row_access(ACTOR,DATASET)

    def test_draft_save_requires_owner_and_never_enables_policy(self):
        spec={'column':'HealthcareID','grants':[{'principal_type':'USER','principal_id':ACTOR,'values':['Menteng']}]}
        with patch.dict('os.environ', {'STUDIO_DATASET_ROW_ACCESS_DRAFTS_ENABLED':'true'}, clear=True), \
             patch.object(metadata, 'require_access') as access, \
             patch.object(metadata, '_call', return_value={'version':1}) as rpc:
            result=metadata.save_policy_draft(ACTOR,DATASET,spec,0)
        access.assert_called_once_with(ACTOR,'DATASET',DATASET,'share')
        self.assertFalse(result['active'])
        self.assertEqual(rpc.call_args.kwargs['Enabled'],0)
        self.assertEqual(rpc.call_args.kwargs['Items'][0]['value'],'Menteng')

    def test_api_rejects_active_flag_and_requires_csrf(self):
        app=Flask(__name__); app.register_blueprint(api.studio_datasets_bp)
        client=app.test_client()
        with patch.object(api,'_principal',return_value=ACTOR), patch.object(api,'_mutating',side_effect=PermissionError('CSRF_ORIGIN_REJECTED')), \
             patch.object(metadata,'save_policy_draft') as save:
            response=client.put(f'/api/studio/datasets/{DATASET}/row-access/draft',json={'column':'x','grants':[],'expected_version':0})
        self.assertEqual(response.status_code,403);save.assert_not_called()
        with patch.object(api,'_principal',return_value=ACTOR), patch.object(api,'_mutating'), \
             patch.object(metadata,'save_policy_draft') as save:
            response=client.put(f'/api/studio/datasets/{DATASET}/row-access/draft',json={'column':'x','grants':[],'expected_version':0,'active':True})
        self.assertEqual(response.status_code,400);save.assert_not_called()

    def test_policy_change_during_read_fails_closed(self):
        from app.services.studio_row_access_policy import parse_resolved_policy
        initial=parse_resolved_policy({'protected':True,'column':'HealthcareID','values':['Menteng']})
        changed=parse_resolved_policy({'protected':True,'column':'HealthcareID','values':[]})
        with patch.object(metadata,'resolve_row_access',return_value=changed):
            with self.assertRaisesRegex(RowAccessPolicyError,'ROW_ACCESS_POLICY_CHANGED'):
                metadata.verify_before_response(ACTOR,DATASET,initial)

    def test_pipeline_source_status_requires_pipeline_access_not_dataset_access(self):
        pipeline='33333333-3333-4333-8333-333333333333'
        with patch.dict('os.environ', {'STUDIO_DATASET_ROW_ACCESS_ENABLED':'true'}, clear=True), \
             patch.object(metadata,'require_access') as access, patch.object(metadata,'_call',return_value={'protected':True}) as call:
            self.assertTrue(metadata.source_protected_for_pipeline(ACTOR,DATASET,pipeline,2))
        access.assert_called_once_with(ACTOR,'PIPELINE',pipeline,'read')
        self.assertEqual(call.call_args.kwargs['PipelineVersion'],2)


if __name__ == '__main__': unittest.main()
