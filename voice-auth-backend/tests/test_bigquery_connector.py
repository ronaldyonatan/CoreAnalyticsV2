"""Offline contract tests for the BigQuery read-only connector (no cloud credentials)."""
import json
import unittest
from dataclasses import replace
from unittest.mock import MagicMock, patch

from app.connectors import bigquery_adapter as bq

CREDENTIAL = json.dumps({
    'type': 'service_account', 'client_email': 'reader@sample-project.iam.gserviceaccount.com',
    'private_key_id': 'test', 'private_key': '-----BEGIN PRIVATE KEY-----\nTEST\n-----END PRIVATE KEY-----\n',
    'token_uri': 'https://oauth2.googleapis.com/token', 'project_id': 'sample-project'
})
TARGET = bq.BigQueryTarget('sample-project','analytics','reader@sample-project.iam.gserviceaccount.com',CREDENTIAL)


class BigQueryConnectorContract(unittest.TestCase):
    def test_project_scope(self):
        from flask import Flask
        from app.routes.studio_connections_api import _body
        payload=dict(connector_type='bigquery', connection_name='Cloud', server_host=TARGET.project,
                     login_username=TARGET.service_email,password=CREDENTIAL)
        with Flask(__name__).test_request_context(json=payload):
            target=bq.make_target(_body(native=True))
        self.assertEqual(bq.validate_target(target).dataset,'')
        client=MagicMock()
        client.list_datasets.return_value=[MagicMock(dataset_id='finance'), MagicMock(dataset_id='analytics')]
        client.list_tables.return_value=[MagicMock(table_type='TABLE',table_id='report')]
        with patch.object(bq,'_client',return_value=client):
            self.assertTrue(bq.test_connection(target)['success'])
            self.assertEqual(bq.browse(target,'fin')['items'][0]['name'],'finance')
            source=bq.browse(target,dataset='finance')['items'][0]
            self.assertEqual(bq._source(target,source),'sample-project.finance.report')
            with self.assertRaises(ValueError):
                bq.browse(TARGET,dataset='finance')
            with self.assertRaises(ValueError):
                bq._source(TARGET,source)
            with self.assertRaises(ValueError):
                bq._source(target,dict(source,schema='other.project'))
        client.query.assert_not_called()

    def test_credentials_and_endpoint_validation_are_strict(self):
        self.assertEqual(bq._credential_info(TARGET)['type'], 'service_account')
        for info in [dict(json.loads(CREDENTIAL),token_uri='https://evil.example/token'),
                     dict(json.loads(CREDENTIAL),client_email='attacker@evil.example')]:
            with self.subTest(info=info['client_email']), self.assertRaisesRegex(ValueError,'BIGQUERY_SERVICE_ACCOUNT_JSON_INVALID'):
                bq._credential_info(replace(TARGET,credential_json=json.dumps(info)))
        for target in [replace(TARGET,encrypt=False),replace(TARGET,project='../../test'),
                       replace(TARGET,dataset='..'),replace(TARGET,credential_json='')]:
            with self.subTest(target=target.project), self.assertRaisesRegex(ValueError,'BIGQUERY_CONNECTION_INVALID'):
                bq.validate_target(target)

    def test_metadata_read_and_row_preview_never_launch_query_job(self):
        client=MagicMock()
        dataset=MagicMock(dataset_id='analytics',location='US')
        table=MagicMock(table_type='TABLE',schema=[MagicMock(name='id',field_type='STRING',mode='NULLABLE')])
        rows=[['one'],['two']]
        client.get_dataset.return_value=dataset
        client.list_tables.return_value=[MagicMock(table_type='TABLE',table_id='items')]
        client.get_table.return_value=table
        client.list_rows.return_value=rows
        with patch.object(bq,'_client',return_value=client):
            self.assertTrue(bq.test_connection(TARGET)['success'])
            self.assertEqual(bq.browse(TARGET)['items'],[{'schema':'analytics','name':'items','type':'BASE TABLE'}])
            result=bq.preview(TARGET,{'schema':'analytics','name':'items','type':'BASE TABLE'})
        self.assertEqual(result['rows'],rows)
        client.query.assert_not_called()
        self.assertEqual(client.list_rows.call_args.kwargs['max_results'],51)
        self.assertEqual(client.list_rows.call_args.kwargs['start_index'],0)

    def test_filter_and_view_cannot_trigger_unbounded_query(self):
        source={'schema':'analytics','name':'items','type':'BASE TABLE'}
        with self.assertRaisesRegex(ValueError,'BIGQUERY_FILTER_OR_POLICY_UNSUPPORTED'):
            bq.preview(TARGET,source,filters={'id':{'mode':'include','values':['a']}})
        with patch.object(bq,'_client') as mocked:
            mocked.return_value.get_table.return_value.table_type='VIEW'
            with self.assertRaisesRegex(ValueError,'BIGQUERY_VIEW_PREVIEW_UNSUPPORTED'):
                bq.preview(TARGET,{**source,'type':'VIEW'})
        with self.assertRaisesRegex(ValueError,'BIGQUERY_PIPELINE_NOT_SUPPORTED'):
            bq.bind_source(None,None,None,None)


if __name__=='__main__':
    unittest.main()
