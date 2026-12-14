import unittest
from app.services.studio_validation_state import ValidationState, ValidationConflict, start_comparison, comparison_result, approve, reject

class ValidationStateTests(unittest.TestCase):
    def checked(self, state, candidate, count):
        checking=start_comparison(state,candidate=candidate,expected_generation=state.generation)
        return comparison_result(checking,expected_active=state.active,expected_generation=checking.generation,candidate=candidate,historical_changes=count)

    def test_new_candidate_blocks_old_approval_before_comparison_finishes(self):
        first=self.checked(ValidationState(active='approved'),'v1',1)
        checking=start_comparison(first,candidate='v2',expected_generation=first.generation)
        self.assertEqual((checking.active,checking.candidate,checking.status),('approved','v2','checking'))
        with self.assertRaises(ValidationConflict): approve(checking,candidate='v1',expected_generation=first.generation)
        second=comparison_result(checking,expected_active='approved',expected_generation=checking.generation,candidate='v2',historical_changes=3)
        self.assertEqual(approve(second,candidate='v2',expected_generation=second.generation).active,'v2')

    def test_stale_comparison_cannot_replace_new_candidate(self):
        first=start_comparison(ValidationState(active='approved'),candidate='v1',expected_generation=0)
        second=start_comparison(first,candidate='v2',expected_generation=first.generation)
        with self.assertRaises(ValidationConflict): comparison_result(second,expected_active='approved',expected_generation=first.generation,candidate='v1',historical_changes=0)

    def test_rejection_keeps_active(self):
        state=self.checked(ValidationState(active='approved'),'v1',1)
        result=reject(state,candidate='v1',expected_generation=state.generation)
        self.assertEqual((result.active,result.candidate,result.status),('approved',None,'ready'))

    def test_no_change_promotes_new_candidate(self):
        pending=self.checked(ValidationState(active='approved'),'v1',1)
        result=self.checked(pending,'v2',0)
        self.assertEqual((result.active,result.candidate,result.status),('v2',None,'ready'))

if __name__=='__main__': unittest.main()
