import copy
import json
import tempfile
import unittest
import uuid
from pathlib import Path
from unittest.mock import Mock,patch
from app.services.studio_graph_preview import validate_graph_request
from app.services.studio_integrations import validate_destination
from app.services.studio_dispatcher import committed_outputs
from app.services.studio_batch_bindings import bind_run

DATASET='11111111-1111-4111-8111-111111111111'
CONNECTION='22222222-2222-4222-8222-222222222222'
class IntegrationContractTests(unittest.TestCase):
    def config(self):return {'kind':'typesense','connection_id':CONNECTION,'collection':'items','mode':'upsert','id_column':'id','mapping':{'name':'name'},'batch_size':100,'alias':None}
    def test_secrets_paths_and_arbitrary_destinations_are_not_saved(self):
        config=self.config();self.assertEqual(validate_destination(config),config)
        for patch_value in ({'api_key':'secret'},{'host':'http://metadata'},{'kind':'unregistered'},{'mapping':{'a':[]}}):
            with self.subTest(patch=patch_value),self.assertRaises(ValueError):validate_destination({**config,**patch_value})
    def test_receipt_contains_no_fake_parquet_path_and_must_match_output(self):
        run=str(uuid.uuid4());graph={'outputs':[{'id':'out','name':'Items','input':{'node':'source','port':'main'},'destination':self.config()}]}
        with tempfile.TemporaryDirectory() as temp:
            directory=Path(temp)/run;directory.mkdir()
            metrics={'records_read':2,'records_transformed':2,'records_written':1,'records_rejected':1,'retries':0}
            item={'id':'out','name':'Items','kind':'typesense','connection_id':CONNECTION,'collection':'items','metrics':metrics,'schema':{'type':'struct','fields':[]}}
            manifest={'version':1,'run_id':run,'outputs':[item]};path=directory/'manifest.json';path.write_text(json.dumps(manifest))
            self.assertNotIn('path',committed_outputs(temp,run,graph)[0])
            item['connection_id']=DATASET;path.write_text(json.dumps(manifest))
            with self.assertRaisesRegex(ValueError,'MANIFEST_INVALID'):committed_outputs(temp,run,graph)
    def test_file_permission_failure_precedes_source_credentials(self):
        graph={'sources':[{'id':'db','kind':'dataset','dataset_id':DATASET},{'id':'file','kind':'file','file_source_id':DATASET,'schema':[{'name':'id','type':'string'}]}],
               'nodes':[{'id':'append','inputs':[{'node':'db','port':'main'},{'node':'file','port':'main'}],'steps':[{'type':'append','mode':'all','conflict':'compatible'}]}],
               'outputs':[{'id':'out','name':'Items','input':{'node':'append','port':'main'}}]}
        validate_graph_request(graph);target=Mock()
        with patch('app.services.studio_file_sources.bind',side_effect=ValueError('FILE_SOURCE_NOT_FOUND')):
            with self.assertRaisesRegex(ValueError,'FILE_SOURCE_NOT_FOUND'):
                bind_run('actor',str(uuid.uuid4()),graph,{DATASET:{'access_mode':'DIRECT','connection_id':CONNECTION}},target)
        target.assert_not_called()
