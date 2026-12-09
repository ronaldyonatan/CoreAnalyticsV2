"""Deliver queued EA invitations. Uncertain SMTP results are not retried automatically."""
import hashlib
import os
import smtplib
import ssl
import time
from app.services.identity_pg_connection import identity_connect
from app.services.ea_calendar_invites import invitation


def _enabled(name, default=False):
    return os.getenv(name, 'true' if default else 'false').strip().lower() in {'1', 'true', 'yes', 'on'}


def deliver(payload, recipient):
    meeting = payload['meeting']
    host = os.getenv('CORE_SMTP_HOST', '').strip()
    username = os.getenv('CORE_SMTP_USERNAME', '').strip()
    password = os.getenv('CORE_SMTP_PASSWORD', '')
    sender = (os.getenv('CORE_SMTP_FROM') or username).strip()
    if not host or not sender:
        raise RuntimeError('SMTP_NOT_CONFIGURED')
    uid = hashlib.sha256(meeting['id'].encode()).hexdigest() + '@coreanalytics'
    message = invitation(uid=uid, title=meeting['title'], starts_at=f"{meeting['date']}T{meeting['startTime']}", ends_at=f"{meeting['date']}T{meeting['endTime']}", zone='Asia/Jakarta', organizer=sender, recipient=recipient, location=meeting.get('room', ''), meeting_url=meeting.get('meetingUrl', ''), description=f"Proyek: {payload['project']}\nPIC: {meeting.get('owner', '')}")
    use_ssl = _enabled('CORE_SMTP_USE_SSL')
    use_tls = _enabled('CORE_SMTP_USE_TLS', not use_ssl)
    port = int(os.getenv('CORE_SMTP_PORT') or ('465' if use_ssl else '587'))
    cls = smtplib.SMTP_SSL if use_ssl else smtplib.SMTP
    with cls(host, port, timeout=20, **({'context': ssl.create_default_context()} if use_ssl else {})) as smtp:
        if not use_ssl and use_tls:
            smtp.starttls(context=ssl.create_default_context())
        if username and password:
            smtp.login(username, password)
        smtp.send_message(message)


def process_one():
    with identity_connect(application_name='ea_invitation_worker') as conn:
        conn.execute('SET TRANSACTION READ WRITE')
        conn.execute("UPDATE ca_ea.meeting_invitation SET state='failed',error_code='DELIVERY_UNKNOWN' WHERE state='sending' AND claimed_at < now() - interval '5 minutes'")
        row = conn.execute("""SELECT meeting_id,recipient,payload FROM ca_ea.meeting_invitation
            WHERE state='pending' ORDER BY next_attempt FOR UPDATE SKIP LOCKED LIMIT 1""").fetchone()
        if not row:
            return False
        meeting_id, recipient, payload = row
        conn.execute("UPDATE ca_ea.meeting_invitation SET state='sending',claimed_at=now(),attempts=attempts+1 WHERE meeting_id=%s AND recipient=%s", (meeting_id, recipient))
    # Do not resend after an uncertain outcome: SMTP acceptance and database commit are not atomic.
    try:
        with identity_connect(application_name='ea_invitation_check') as conn:
            state = conn.execute("SELECT state FROM ca_ea.workspace WHERE id='enterprise'").fetchone()
        records = state[0].get('projectWorkspaces', {}).get(payload['meeting'].get('_project_id', ''), {}).get('records', []) if state else []
        if not records:
            # Resolve from payload project ID, independent of project title.
            with identity_connect(application_name='ea_invitation_check') as conn:
                result = conn.execute('SELECT project_id FROM ca_ea.meeting_invitation WHERE meeting_id=%s AND recipient=%s', (meeting_id, recipient)).fetchone()
            records = state[0].get('projectWorkspaces', {}).get(result[0], {}).get('records', []) if state and result else []
        current = next((item for item in records if item.get('id') == meeting_id), None)
        original = payload['meeting']
        if not current or any(current.get(key) != original.get(key) for key in ('date', 'startTime', 'endTime', 'title', 'room', 'meetingUrl', 'invitees')):
            raise RuntimeError('MEETING_CHANGED')
        deliver(payload, recipient)
        status, error = 'sent', None
    except Exception as exc:
        status = 'failed'
        error = str(exc) if isinstance(exc, RuntimeError) and str(exc) in {'MEETING_CHANGED', 'SMTP_NOT_CONFIGURED'} else 'DELIVERY_FAILED'
    with identity_connect(application_name='ea_invitation_result') as conn:
        conn.execute('SET TRANSACTION READ WRITE')
        conn.execute("UPDATE ca_ea.meeting_invitation SET state=%s,error_code=%s,sent_at=CASE WHEN %s='sent' THEN now() ELSE NULL END WHERE meeting_id=%s AND recipient=%s AND state='sending'", (status, error, status, meeting_id, recipient))
    return True


def serve():
    while True:
        try:
            if not process_one(): time.sleep(3)
        except Exception:
            time.sleep(10)


if __name__ == '__main__': serve()
