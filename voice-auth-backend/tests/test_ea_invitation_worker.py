import unittest
from unittest.mock import MagicMock, patch
from app.services.ea_invitation_worker import deliver


class WorkerTest(unittest.TestCase):
    @patch.dict('os.environ', {'CORE_SMTP_HOST': 'smtp.example.com', 'CORE_SMTP_FROM': 'sender@example.com', 'CORE_SMTP_USERNAME': '', 'CORE_SMTP_PASSWORD': '', 'CORE_SMTP_USE_TLS': 'false'}, clear=True)
    @patch('app.services.ea_invitation_worker.smtplib.SMTP')
    def test_deliver_constructs_invitation_without_real_smtp(self, factory):
        smtp = MagicMock()
        factory.return_value.__enter__.return_value = smtp
        deliver({'project': 'Project', 'meeting': {'id': 'meeting-1', 'title': 'Meeting', 'date': '2027-01-01', 'startTime': '10:00', 'endTime': '11:00', 'room': 'Nexus 1'}}, 'person@example.com')
        message = smtp.send_message.call_args.args[0]
        self.assertEqual(message['To'], 'person@example.com')
        self.assertTrue(any(part.get_filename() == 'undangan.ics' for part in message.walk()))


if __name__ == '__main__': unittest.main()
