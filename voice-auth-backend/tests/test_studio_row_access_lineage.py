import unittest
from unittest.mock import Mock, patch

from app.services.studio_row_access_lineage import output_dataset_lineage, require_unprotected_output
from app.services.studio_row_access_policy import RowAccessPolicyError

DATASET='11111111-1111-4111-8111-111111111111'
OTHER='22222222-2222-4222-8222-222222222222'
PIPELINE='33333333-3333-4333-8333-333333333333'


class LineageTests(unittest.TestCase):
    def setUp(self):
        self.graph={'sources':[{'id':'s1','kind':'dataset','dataset_id':DATASET},
                               {'id':'s2','kind':'dataset','dataset_id':OTHER}],
                    'nodes':[{'id':'n','inputs':[{'node':'s1','port':'main'}]}],
                    'outputs':[{'id':'out','input':{'node':'n','port':'main'}},
                               {'id':'other','input':{'node':'s2','port':'main'}}]}

    def test_only_ancestors_of_the_requested_output_are_checked(self):
        self.assertEqual(output_dataset_lineage(self.graph,'out'),frozenset([DATASET]))

    def test_protected_source_is_blocked(self):
        store=Mock();store.get.return_value={'document':{'graph':self.graph}}
        resolve=Mock(return_value=True)
        with self.assertRaisesRegex(RowAccessPolicyError,'DERIVED_OUTPUT_BLOCKED'):
            require_unprotected_output('actor',{'pipeline_id':PIPELINE,'version':2,'output_node_id':'out'},store,resolve)
        store.get.assert_called_once_with('actor',PIPELINE,2)
        resolve.assert_called_once_with('actor',DATASET,PIPELINE,2)

    def test_unknown_and_cyclic_lineage_fail_closed(self):
        with self.assertRaises(RowAccessPolicyError): output_dataset_lineage(self.graph,'missing')
        self.graph['nodes'][0]['inputs']=[{'node':'n','port':'main'}]
        with self.assertRaises(RowAccessPolicyError): output_dataset_lineage(self.graph,'out')

    def test_unavailable_metadata_never_grants_access(self):
        store=Mock();store.get.side_effect=RuntimeError('upstream')
        with self.assertRaisesRegex(RowAccessPolicyError,'LINEAGE_UNAVAILABLE'):
            require_unprotected_output('actor',{'pipeline_id':PIPELINE,'version':1,'output_node_id':'out'},store,Mock())

    def test_ambiguous_source_status_never_grants_output_access(self):
        store=Mock();store.get.return_value={'document':{'graph':self.graph}}
        record={'pipeline_id':PIPELINE,'version':2,'output_node_id':'out'}
        for value in (None, 0, 1, 0.0, '', {}, []):
            with self.subTest(value=value), self.assertRaisesRegex(RowAccessPolicyError,'LINEAGE_UNAVAILABLE'):
                require_unprotected_output('actor',record,store,Mock(return_value=value))

    def test_pipeline_store_blocks_protected_derived_output(self):
        from app.services.studio_pipelines import PipelineStore, PipelineError
        store=PipelineStore()
        record={'run_id':OTHER,'version':2,'output_node_id':'out'}
        with patch.dict('os.environ',{'STUDIO_DATASET_ROW_ACCESS_ENABLED':'true'},clear=True), \
             patch.object(store,'call',return_value=record), patch.object(store,'_job',return_value={'pipeline_id':PIPELINE}), \
             patch.object(store,'get',return_value={'document':{'graph':self.graph}}), \
             patch('app.services.studio_row_access_metadata.source_protected_for_pipeline',return_value=True):
            with self.assertRaisesRegex(PipelineError,'PIPELINE_ROW_ACCESS_BLOCKED'):
                store.output('actor',OTHER)

    def test_pipeline_viewer_without_dataset_grant_can_check_protection(self):
        store=Mock();store.get.return_value={'document':{'graph':self.graph}}
        resolve=Mock(return_value=False)
        require_unprotected_output('viewer',{'pipeline_id':PIPELINE,'version':2,'output_node_id':'out'},store,resolve)
        resolve.assert_called_once_with('viewer',DATASET,PIPELINE,2)


if __name__ == '__main__': unittest.main()
