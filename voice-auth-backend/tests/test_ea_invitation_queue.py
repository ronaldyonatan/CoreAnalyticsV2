import unittest
from app.services.ea_invitation_queue import new_meetings


def state(records):
    return {'activities': [{'id': 'project-1', 'name': 'Project'}], 'projectWorkspaces': {'project-1': {'records': records}}}


def meeting(**values):
    return {'id': 'meeting-1', 'kind': 'meeting', 'title': 'Meeting', 'date': '2027-01-01', 'startTime': '10:00', 'endTime': '11:00', 'inviteOnCreate': True, 'invitees': [{'name': 'Test', 'email': 'test@example.com'}], **values}


class QueueTest(unittest.TestCase):
    def test_only_new_flagged_meetings(self):
        self.assertEqual(len(list(new_meetings(state([]), state([meeting()])))), 1)
        self.assertEqual(list(new_meetings(state([meeting()]), state([meeting(title='Edited')]))), [])
        self.assertEqual(list(new_meetings(state([]), state([meeting(inviteOnCreate=False)]))), [])

    def test_deduplicates_recipients_and_rejects_invalid_time(self):
        record = meeting(invitees=[{'email': 'test@example.com'}, {'email': 'TEST@example.com'}])
        self.assertEqual(len(list(new_meetings(state([]), state([record])))), 1)
        with self.assertRaises(ValueError):
            list(new_meetings(state([]), state([meeting(endTime='09:00')])))

    def test_invitation_for_independent_project(self):
        current = {'activities': [], 'independentProjects': [{'id': 'project-1', 'name': 'Non-RKAT'}],
                   'projectWorkspaces': {'project-1': {'records': [meeting()]}}}
        queued = list(new_meetings({}, current))
        self.assertEqual(len(queued), 1)
        self.assertEqual(queued[0][2], 'Non-RKAT')


if __name__ == '__main__': unittest.main()
