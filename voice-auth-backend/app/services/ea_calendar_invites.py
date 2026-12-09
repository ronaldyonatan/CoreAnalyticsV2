"""Create interoperable iCalendar meeting invitations without sending mail."""
from datetime import datetime, timezone
from email.message import EmailMessage
from email.utils import formataddr, parseaddr
from zoneinfo import ZoneInfo
from urllib.parse import urlsplit
import re


def _text(value):
    return str(value).replace('\\', '\\\\').replace(';', '\\;').replace(',', '\\,').replace('\r\n', '\\n').replace('\n', '\\n').replace('\r', '\\n')


def _fold(line):
    """RFC 5545 lines are folded at 75 octets, not 75 characters."""
    result, part, limit = [], '', 75
    for char in line:
        if len((part + char).encode('utf-8')) > limit:
            result.append(part)
            part, limit = ' ', 75
        part += char
    result.append(part)
    return '\r\n'.join(result)


def _email(value):
    text = str(value).strip()
    name, address = parseaddr(text)
    if name or address != text or not re.fullmatch(r'[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+', address):
        raise ValueError('Invalid email address')
    return address


def invitation(*, uid, title, starts_at, ends_at, zone, organizer, recipient, description='', location='', meeting_url='', sequence=0, method='REQUEST', now=None):
    """Build an invitation or cancellation; callers must persist and authorize delivery."""
    organizer, recipient = _email(organizer), _email(recipient)
    if method not in {'REQUEST', 'CANCEL'} or not re.fullmatch(r'[a-zA-Z0-9._@-]{1,200}', uid):
        raise ValueError('Invalid calendar identity or method')
    if not isinstance(sequence, int) or sequence < 0:
        raise ValueError('Invalid sequence')
    if meeting_url:
        if not isinstance(meeting_url, str) or len(meeting_url) > 2048 or re.search(r'[\x00-\x20\x7f]', meeting_url):
            raise ValueError('Invalid meeting URL')
        parsed = urlsplit(meeting_url)
        if parsed.scheme not in {'http', 'https'} or not parsed.hostname:
            raise ValueError('Invalid meeting URL')
        description = f'{description}\nLink online meeting: {meeting_url}'
    tz = ZoneInfo(zone)
    start = datetime.fromisoformat(starts_at)
    end = datetime.fromisoformat(ends_at)
    if start.tzinfo or end.tzinfo or end <= start:
        raise ValueError('Invalid meeting time')
    stamp = lambda value: value.astimezone(timezone.utc).strftime('%Y%m%dT%H%M%SZ')
    lines = ['BEGIN:VCALENDAR', 'PRODID:-//CoreAnalytics//Project Meetings//ID', 'VERSION:2.0', 'CALSCALE:GREGORIAN', f'METHOD:{method}', 'BEGIN:VEVENT',
             f'UID:{uid}', f'DTSTAMP:{stamp(now or datetime.now(timezone.utc))}', f'DTSTART:{stamp(start.replace(tzinfo=tz))}', f'DTEND:{stamp(end.replace(tzinfo=tz))}',
             f'SEQUENCE:{sequence}', f'SUMMARY:{_text(title)}', f'DESCRIPTION:{_text(description)}', f'LOCATION:{_text(location)}',
             *([f'URL:{meeting_url}'] if meeting_url else []), f'ORGANIZER:mailto:{organizer}', f'ATTENDEE;RSVP=TRUE;ROLE=REQ-PARTICIPANT:mailto:{recipient}', f'STATUS:{"CANCELLED" if method == "CANCEL" else "CONFIRMED"}', 'END:VEVENT', 'END:VCALENDAR']
    ical = '\r\n'.join(_fold(line) for line in lines) + '\r\n'
    message = EmailMessage()
    message['From'] = formataddr(('CoreAnalytics', organizer))
    message['To'] = recipient
    message['Subject'] = ('Pembatalan: ' if method == 'CANCEL' else 'Undangan: ') + title
    message.set_content(f'{title}\n{description}\n')
    message.add_alternative(ical, subtype='calendar', params={'method': method, 'charset': 'UTF-8'})
    message.add_attachment(ical.encode('utf-8'), maintype='application', subtype='ics', filename='undangan.ics')
    return message
