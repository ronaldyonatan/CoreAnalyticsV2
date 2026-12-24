"""One dedicated outbox. No bridge to native sessions, files or other PTs."""
import os
import time
import psycopg
from app.services.ea_invitation_worker import deliver, _enabled


def connect():
    return psycopg.connect(host='postgres-db', dbname='coreanalytics', user='nd_mailer',
        password=os.environ['ND_MAIL_PASSWORD'], sslmode='verify-full', sslrootcert='/pg-ca.crt',
        connect_timeout=5, options='-c statement_timeout=5000')


def process_one():
    with connect() as db:
        db.execute("""UPDATE ca_ea.meeting_invitation SET state='failed',error_code='DELIVERY_UNKNOWN'
            WHERE state='sending' AND claimed_at<now()-interval '5 minutes'""")
        row=db.execute("""SELECT meeting_id,recipient FROM ca_ea.meeting_invitation
            WHERE state='pending' ORDER BY created_at FOR UPDATE SKIP LOCKED LIMIT 1""").fetchone()
        if not row:
            return False
        db.execute("""UPDATE ca_ea.meeting_invitation SET state='sending',claimed_at=now()
            WHERE meeting_id=%s AND recipient=%s""",row)
    # Recheck current PT, sender, grants and meeting after claiming. Never
    # automatically retry an uncertain SMTP handoff.
    with connect() as db:
        current=db.execute('SELECT payload FROM ca_ea.dispatchable WHERE meeting_id=%s AND recipient=%s',row).fetchone()
    error='MEETING_OR_ACCESS_CHANGED'
    if current:
        try:
            payload=current[0]
            payload['meeting']['id']='nitrasanata-dharma/'+row[0]
            if not (_enabled('CORE_SMTP_USE_SSL') or _enabled('CORE_SMTP_USE_TLS', True)):
                raise RuntimeError('SMTP_TLS_REQUIRED')
            deliver(payload,row[1])
            error=None
        except Exception:
            error='DELIVERY_FAILED'
    with connect() as db:
        db.execute("""UPDATE ca_ea.meeting_invitation SET state=%s,error_code=%s,
            sent_at=CASE WHEN %s THEN now() END WHERE meeting_id=%s AND recipient=%s AND state='sending'""",
            ('failed' if error else 'sent',error,error is None,*row))
    return True


if __name__=='__main__':
    while True:
        try:
            if not process_one():
                time.sleep(5)
        except Exception as exc:
            print('PT outbox unavailable',type(exc).__name__,flush=True)
            time.sleep(15)
