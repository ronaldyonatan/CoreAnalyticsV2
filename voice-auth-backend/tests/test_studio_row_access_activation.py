import json
import unittest
from unittest.mock import patch
from flask import Flask
from app.services import studio_row_access_metadata as metadata
from app.services.studio_row_access_policy import RowAccessPolicyError
from app.routes import studio_datasets_api as api

ACTOR='11111111-1111-4111-8111-111111111111'
DATASET='22222222-2222-4222-8222-222222222222'


class ActivationTests(unittest.TestCase):
    def test_activation_requires_enforcement_mode(self):
        with patch.dict('os.environ', {}, clear=True), patch.object(metadata,'_call') as call:
            with self.assertRaisesRegex(RowAccessPolicyError,'ROW_ACCESS_NOT_ENABLED'):
                metadata.set_policy_active(ACTOR,DATASET,True,1)
        call.assert_not_called()

    def test_enable_and_disable_bind_owner_request_and_exact_version(self):
        for active, action in ((True,'ENABLE'),(False,'DISABLE')):
            with self.subTest(active=active), patch.dict('os.environ',{'STUDIO_DATASET_ROW_ACCESS_ENABLED':'true'},clear=True), \
                 patch.object(metadata,'require_access') as access, \
                 patch.object(metadata,'_call',return_value={'version':3,'enabled':int(active)}) as call:
                self.assertEqual(metadata.set_policy_active(ACTOR,DATASET,active,2),{'dataset_id':DATASET,'version':3,'active':active})
            access.assert_called_once_with(ACTOR,'DATASET',DATASET,'share')
            call.assert_called_once_with(ACTOR,DATASET,action,'DATASET_ROW_ACCESS_STATE_SAVED',ExpectedVersion=2)

    def test_invalid_inputs_do_not_reach_gateway(self):
        for active, version in ((1,1),('true',1),(True,True),(True,0),(True,1.0)):
            with self.subTest(active=active,version=version), patch.dict('os.environ',{'STUDIO_DATASET_ROW_ACCESS_ENABLED':'true'},clear=True), \
                 patch.object(metadata,'_call') as call:
                with self.assertRaises(RowAccessPolicyError): metadata.set_policy_active(ACTOR,DATASET,active,version)
            call.assert_not_called()

    def test_ambiguous_or_stale_activation_response_is_rejected(self):
        for row in ({'version':2,'enabled':1},{'version':3,'enabled':0},{'version':3,'enabled':1.0}, {'version':3}):
            with self.subTest(row=row), patch.dict('os.environ',{'STUDIO_DATASET_ROW_ACCESS_ENABLED':'true'},clear=True), \
                 patch.object(metadata,'require_access'), patch.object(metadata,'_call',return_value=row):
                with self.assertRaisesRegex(RowAccessPolicyError,'LOOKUP_UNAVAILABLE'):
                    metadata.set_policy_active(ACTOR,DATASET,True,2)

    def test_get_displays_active_policy_without_changing_it(self):
        row={'version':3,'enabled':1,'column_name':'HealthcareID','grants_json':json.dumps([
            {'principal_type':'USER','principal_id':ACTOR,'allowed_value':'001'}])}
        with patch.dict('os.environ',{'STUDIO_DATASET_ROW_ACCESS_DRAFTS_ENABLED':'true'},clear=True), \
             patch.object(metadata,'require_access'), patch.object(metadata,'_call',return_value=row):
            policy=metadata.get_policy_draft(ACTOR,DATASET)
        self.assertTrue(policy['active']); self.assertEqual(policy['grants'][0]['values'],['001'])

    def test_state_route_requires_csrf_and_strict_body(self):
        app=Flask(__name__);app.register_blueprint(api.studio_datasets_bp);client=app.test_client()
        url=f'/api/studio/datasets/{DATASET}/row-access/state'
        with patch.object(api,'_principal',return_value=ACTOR), \
             patch.object(api,'_mutating',side_effect=PermissionError('CSRF_ORIGIN_REJECTED')), \
             patch.object(metadata,'set_policy_active') as activate:
            self.assertEqual(client.post(url,json={'active':True,'expected_version':1}).status_code,403)
        activate.assert_not_called()
        with patch.object(api,'_principal',return_value=ACTOR), patch.object(api,'_mutating'), \
             patch.object(metadata,'set_policy_active') as activate:
            self.assertEqual(client.post(url,json={'active':True,'expected_version':1,'actor':ACTOR}).status_code,400)
        activate.assert_not_called()

    def test_state_route_returns_confirmed_saved_state(self):
        app=Flask(__name__);app.register_blueprint(api.studio_datasets_bp);client=app.test_client()
        with patch.object(api,'_principal',return_value=ACTOR), patch.object(api,'_mutating'), \
             patch.object(metadata,'set_policy_active',return_value={'dataset_id':DATASET,'version':2,'active':True}) as activate:
            response=client.post(f'/api/studio/datasets/{DATASET}/row-access/state',json={'active':True,'expected_version':1})
        self.assertEqual(response.status_code,200); self.assertTrue(response.json['data']['active'])
        self.assertEqual(response.headers['Cache-Control'],'no-store')
        activate.assert_called_once_with(ACTOR,DATASET,True,1)
