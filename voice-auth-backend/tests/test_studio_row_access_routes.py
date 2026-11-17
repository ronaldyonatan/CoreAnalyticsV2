import unittest
from unittest.mock import patch
from flask import Flask
from app.routes import studio_datasets_api as api
from app.services.studio_row_access_policy import RowAccessPolicyError, parse_resolved_policy

USER='11111111-1111-4111-8111-111111111111'
DATASET='22222222-2222-4222-8222-222222222222'


class RowAccessRouteTests(unittest.TestCase):
    def setUp(self):
        app=Flask(__name__);app.register_blueprint(api.studio_datasets_bp);self.client=app.test_client()
        self.row={'dataset_id':DATASET,'connection_id':DATASET,'access_mode':'DIRECT',
                  'source_schema':'dbo','source_name':'daily','source_type':'VIEW'}
        self.policy=parse_resolved_policy({'protected':True,'column':'HealthcareID','values':['Menteng']})

    def test_preview_passes_server_policy_and_checks_again_before_response(self):
        with patch.object(api,'_principal',return_value=USER),patch.object(api,'_require_object_access'), \
             patch.object(api.core_api,'_post_mode',return_value={'data':[self.row]}),patch.object(api,'_dataset_connector'), \
             patch.object(api,'_target',return_value='source'),patch.object(api,'_row_access',return_value=self.policy), \
             patch.object(api,'_verify_row_access') as verify,patch.object(api,'preview_sqlserver_object',return_value={'rows':[['Menteng']]}) as preview:
            response=self.client.get(f'/api/studio/datasets/{DATASET}/preview')
        self.assertEqual(response.status_code,200)
        self.assertEqual(preview.call_args.kwargs['row_access'],self.policy)
        verify.assert_called_once()

    def test_policy_revoked_during_read_does_not_return_result(self):
        with patch.object(api,'_principal',return_value=USER),patch.object(api,'_require_object_access'), \
             patch.object(api.core_api,'_post_mode',return_value={'data':[self.row]}),patch.object(api,'_dataset_connector'), \
             patch.object(api,'_target',return_value='source'),patch.object(api,'_row_access',return_value=self.policy), \
             patch.object(api,'_verify_row_access',side_effect=RowAccessPolicyError('ROW_ACCESS_POLICY_CHANGED')), \
             patch.object(api,'preview_sqlserver_object',return_value={'rows':[['sensitive']] }):
            response=self.client.get(f'/api/studio/datasets/{DATASET}/preview')
        self.assertNotEqual(response.status_code,200)
        self.assertNotIn('sensitive',response.get_data(as_text=True))


if __name__ == '__main__': unittest.main()
