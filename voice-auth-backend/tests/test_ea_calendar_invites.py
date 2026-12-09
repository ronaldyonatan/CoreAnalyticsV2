import unittest
from datetime import datetime, timezone
from email import policy
from email.parser import BytesParser

from app.services.ea_calendar_invites import invitation


class CalendarInvitationTest(unittest.TestCase):
    def create(self, **changes):
        values = dict(uid='meeting-123@coreanalytics', title='Rapat tim – strategi', starts_at='2027-02-01T09:00', ends_at='2027-02-01T10:00', zone='Asia/Jakarta', organizer='organizer@example.com', recipient='participant@example.com', description='Agenda, satu; dua\nTindak lanjut', now=datetime(2026, 12, 8, tzinfo=timezone.utc))
        values.update(changes)
        return invitation(**values)

    def test_request_contains_calendar_with_utc_times(self):
        parsed = BytesParser(policy=policy.default).parsebytes(self.create().as_bytes())
        calendar = next(part for part in parsed.walk() if part.get_content_type() == 'text/calendar')
        data = calendar.get_content()
        self.assertEqual(calendar.get_param('method'), 'REQUEST')
        self.assertIn('DTSTART:20270201T020000Z', data)
        self.assertIn('DTEND:20270201T030000Z', data)
        self.assertIn('DESCRIPTION:Agenda\\, satu\\; dua\\nTindak lanjut', data)
        self.assertIn('ATTENDEE;RSVP=TRUE;ROLE=REQ-PARTICIPANT:mailto:participant@example.com', data)
        self.assertTrue(any(part.get_filename() == 'undangan.ics' for part in parsed.walk()))

    def test_cancel_and_utf8_line_folding(self):
        parsed = BytesParser(policy=policy.default).parsebytes(self.create(title='Rencana ' + 'é' * 100, method='CANCEL', sequence=2).as_bytes())
        calendar = next(part for part in parsed.walk() if part.get_content_type() == 'text/calendar')
        data = calendar.get_content()
        self.assertIn('STATUS:CANCELLED', data)
        self.assertIn('SEQUENCE:2', data)
        self.assertTrue(all(len(line.encode('utf-8')) <= 75 for line in data.splitlines()))

    def test_rejects_invalid_time_and_address(self):
        with self.assertRaises(ValueError): self.create(ends_at='2027-02-01T08:00')
        with self.assertRaises(ValueError): self.create(recipient='victim@example.com\nBcc:other@example.com')

    def test_meeting_link_in_email_and_calendar(self):
        url = 'https://meet.example.com/room?key=abc'
        parsed = BytesParser(policy=policy.default).parsebytes(self.create(meeting_url=url).as_bytes())
        plain = next(part for part in parsed.walk() if part.get_content_type() == 'text/plain')
        calendar = next(part for part in parsed.walk() if part.get_content_type() == 'text/calendar')
        self.assertIn(url, plain.get_content())
        self.assertIn(f'URL:{url}', calendar.get_content())
        self.assertIn(f'Link online meeting: {url}', calendar.get_content().replace('\n ', ''))
        with self.assertRaises(ValueError): self.create(meeting_url='javascript:alert(1)')
        with self.assertRaises(ValueError): self.create(meeting_url='https://example.com/\nATTENDEE:bad')


if __name__ == '__main__': unittest.main()
