import copy
import unittest

from app.services.ea_meeting_actions import approve_action, valid_workspace_actions


def workspace():
    return {'projectWorkspaces': {'p': {'records': [{'id': 'm', 'kind': 'meeting',
        'invitees': [{'id': 'pic', 'name': 'PIC', 'email': 'pic@example.com'}],
        'actionItems': [{'id': 'a', 'description': 'Tindak lanjut', 'picUserId': 'pic',
                         'picName': 'PIC', 'division': 'IT', 'startDate': '', 'dueDate': '', 'status': 'pending'}]}]}}, 'projectTasks': {}}


class MeetingActionTests(unittest.TestCase):
    def test_only_assigned_pic_approves_and_creates_linked_task_once(self):
        state = workspace()
        before = copy.deepcopy(state)
        with self.assertRaises(PermissionError):
            approve_action(state, 'p', 'm', 'a', 'other')
        self.assertEqual(state, before)
        task_id = approve_action(state, 'p', 'm', 'a', 'pic')
        task = state['projectTasks']['p'][0]
        self.assertEqual(task['id'], task_id)
        self.assertEqual(task['relatedRecordIds'], ['m'])
        self.assertEqual((task['startDate'], task['endDate']), ('', ''))
        self.assertEqual(approve_action(state, 'p', 'm', 'a', 'pic'), task_id)
        self.assertEqual(len(state['projectTasks']['p']), 1)

    def test_ordinary_write_cannot_forge_or_change_approval(self):
        old = workspace()
        self.assertTrue(valid_workspace_actions(old, {}))
        forged = copy.deepcopy(old)
        forged['projectWorkspaces']['p']['records'][0]['actionItems'][0]['status'] = 'approved'
        self.assertFalse(valid_workspace_actions(forged, old))
        approved = copy.deepcopy(old)
        approve_action(approved, 'p', 'm', 'a', 'pic')
        altered = copy.deepcopy(approved)
        altered['projectWorkspaces']['p']['records'][0]['actionItems'][0]['description'] = 'changed'
        self.assertFalse(valid_workspace_actions(altered, approved))
        altered['projectWorkspaces']['p']['records'] = []
        self.assertFalse(valid_workspace_actions(altered, approved))

    def test_pic_must_be_invited_and_date_range_valid(self):
        state = workspace()
        action = state['projectWorkspaces']['p']['records'][0]['actionItems'][0]
        action['picUserId'] = 'not-invited'
        self.assertFalse(valid_workspace_actions(state, {}))

    def test_note_can_be_saved_without_pic_but_cannot_be_approved(self):
        state = workspace()
        action = state['projectWorkspaces']['p']['records'][0]['actionItems'][0]
        action.update(picUserId='', picName='', startDate='', dueDate='')
        self.assertTrue(valid_workspace_actions(state, {}))
        with self.assertRaises(PermissionError):
            approve_action(state, 'p', 'm', 'a', 'pic')
        self.assertEqual(state['projectTasks'], {})
        action['picUserId'] = 'pic'
        action.update(startDate='2027-02-01', dueDate='2027-01-01')
        self.assertFalse(valid_workspace_actions(state, {}))


if __name__ == '__main__':
    unittest.main()
