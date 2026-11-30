"""Local-only Phase 3F2C request rate limit: 3 challenges/15min, 4th blocked.

WARNING: With a clean 15-minute window this sends THREE real emails to
ca_phase3f_test. It does NOT verify OTPs or change passwords. It only performs
read-only PostgreSQL checks, writes occur through the existing HTTP API.
"""
from __future__ import annotations
import argparse
import getpass
import json
import os
import sys
import urllib.error
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
BASE = 'http://127.0.0.1:5011'
ACCOUNT = 'ca_phase3f_test'

def post(payload):
    req = urllib.request.Request(
        BASE + '/api/auth/forgot-password/request',
        data=json.dumps(payload).encode('utf-8'),
        headers={'Content-Type': 'application/json', 'Origin': BASE},
        method='POST',
    )
    try:
        with urllib.request.urlopen(req, timeout=35) as res:
            return res.status, json.loads(res.read())
    except urllib.error.HTTPError as exc:
        try:
            return exc.code, json.loads(exc.read())
        except ValueError:
            return exc.code, {}

def snapshot():
    from app.services.identity_pg_connection import identity_connect
    with identity_connect() as conn, conn.cursor() as cur:
        cur.execute("SELECT current_user, current_database(), current_setting('transaction_read_only')")
        role, db, read_only = cur.fetchone()
        if (role, db, read_only) != ('coreanalytics_app', 'coreanalytics', 'on'):
            raise RuntimeError('Expected coreanalytics_app / coreanalytics / read-only connection')
        cur.execute('''
            SELECT count(*),
                   count(*) FILTER (WHERE t.created_at >
                      (clock_timestamp() AT TIME ZONE 'Asia/Jakarta') - interval '15 minutes')
              FROM ca_identity.password_reset_token AS t
              JOIN ca_identity.user_account AS u ON u.user_id=t.user_id
             WHERE u.username=%s
        ''', (ACCOUNT,))
        total, recent = cur.fetchone()
        return int(total), int(recent)

def run():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--live', action='store_true', help='Explicit permission to send 3 OTP emails to local trial account')
    args = parser.parse_args()
    if not args.live:
        parser.print_help()
        return 0
    print('Phase 3F2C — controlled request rate limit (local PG only)')
    print('Effects: up to 3 OTP emails to ca_phase3f_test, then 4th request should be suppressed.')
    print('No password change; no OTP/token/hash/email/DB identifiers will be printed.')

    status, body = post({})
    if (status, body.get('code')) != (400, 'IDENTIFIER_REQUIRED'):
        print(f'STOP: Reset gate not enabled: HTTP {status}, code={body.get("code")}')
        return 2

    os.environ.setdefault('CORE_IDENTITY_PG_HOST', '127.0.0.1')
    os.environ.setdefault('CORE_IDENTITY_PG_PORT', '5433')
    os.environ.setdefault('CORE_IDENTITY_PG_DATABASE', 'coreanalytics')
    os.environ.setdefault('CORE_IDENTITY_PG_USER', 'coreanalytics_app')
    pwd = getpass.getpass('PostgreSQL coreanalytics_app password (hidden): ')
    os.environ['CORE_IDENTITY_PG_PASSWORD'] = pwd
    del pwd
    baseline, recent = snapshot()
    if recent != 0:
        print(f'STOP: {recent} challenge(s) already exist within the last 15 minutes.')
        print('No account OTP requests sent. Run again after the 15-minute window is clear.')
        return 2
    print('PASS: clean 15-minute window (0 previous challenges).')
    confirm = input('Type TEST RATE LIMIT to issue THREE OTPs and one rate-limited request: ').strip()
    if confirm != 'TEST RATE LIMIT':
        print('Cancelled; no OTP request sent.')
        return 2

    for n in range(1, 5):
        status, body = post({'identifier': ACCOUNT})
        current_total, current_recent = snapshot()
        expected_delta = min(n, 3)
        delta = current_total - baseline
        valid_http = (status, body.get('code'), body.get('success')) == (200, 'RESET_REQUEST_ACCEPTED', True)
        good = valid_http and delta == expected_delta
        print(f'{"PASS" if good else "FAIL"}: request #{n}: HTTP {status}, code={body.get("code")}, new_challenges={delta} (expected {expected_delta})')
        if not good:
            print('STOP: unexpected DB/API result, no additional request will be sent.')
            return 1
    print('RESULT: PASS (3 issues allowed, fourth suppressed, verified by PostgreSQL row counts).')
    print('Remember: the most recently issued OTP, if still valid, will expire naturally.')
    return 0

if __name__ == '__main__':
    try:
        sys.exit(run())
    except (urllib.error.URLError, OSError, TimeoutError, RuntimeError, ValueError) as exc:
        print(f'REVIEW: {type(exc).__name__}: {str(exc) if isinstance(exc, RuntimeError) else "operation failed"}')
        print('Do not automatically retry OTP requests.')
        sys.exit(2)
