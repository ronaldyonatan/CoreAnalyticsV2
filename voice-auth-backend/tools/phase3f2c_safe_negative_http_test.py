"""Phase 3F2C safe negative HTTP checks for local PostgreSQL preview.

Only fake/nonexistent identities, random reset token, no OTP creation, no email,
no real password changes. Explicitly requires --live and a separately enabled
reset gate on 127.0.0.1:5011. Does NOT test a genuine replay, expiry or rate limits.
"""
from __future__ import annotations

import argparse
import json
import secrets
import sys
import urllib.error
import urllib.request

BASE = 'http://127.0.0.1:5011'


def post(route: str, payload: dict) -> tuple[int, dict]:
    req = urllib.request.Request(
        BASE + route,
        method='POST',
        data=json.dumps(payload).encode('utf-8'),
        headers={
            'Content-Type': 'application/json',
            'Origin': BASE,
        },
    )
    try:
        with urllib.request.urlopen(req, timeout=15) as resp:
            return resp.status, json.load(resp)
    except urllib.error.HTTPError as err:
        try:
            body = json.load(err)
        except (ValueError, UnicodeError):
            body = {}
        return err.code, body


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--live', action='store_true', help='Run local HTTP negatives after manually enabling PG reset gate.')
    args = parser.parse_args()
    if not args.live:
        parser.print_help()
        print('\nNo HTTP requests made; add --live after enabling local-only reset gate.')
        return 0

    print('Phase 3F2C: SAFE negative HTTP checks (localhost:5011 only)')
    print('No real OTP, account password, reset token or email will be used.')

    # Check the gate without consuming an OTP or using a real account.
    status, response = post('/api/auth/forgot-password/request', {})
    if status == 503 and response.get('code') == 'PG_PASSWORD_RESET_DISABLED':
        print('STOP: PG reset gate is disabled. No negative tests executed.')
        return 2
    if (status, response.get('code')) != (400, 'IDENTIFIER_REQUIRED'):
        print(f'STOP: unexpected endpoint state: HTTP {status}, code={response.get("code")}')
        return 2
    print('PASS: enabled gate rejects missing identifier (HTTP 400)')

    # Unpredictable identifier makes accidental collision astronomically unlikely.
    missing_account = '__ca_negative_missing_' + secrets.token_hex(18)
    status, body = post('/api/auth/forgot-password/verify', {
        'identifier': missing_account, 'code': '000000'
    })
    ok_verify = status == 400 and body.get('code') == 'RESET_CODE_INVALID' and not body.get('reset_token')
    print(f'{"PASS" if ok_verify else "FAIL"}: unknown-account OTP refused (HTTP {status}, code={body.get("code")})')
    if not ok_verify:
        return 1

    # The random reset token is not from a legitimate challenge. It is NOT a replay test.
    token = secrets.token_urlsafe(32)
    status, body = post('/api/auth/forgot-password/reset', {
        'reset_token': token,
        'new_password': secrets.token_urlsafe(18) + 'Aa1!'
    })
    ok_token = status == 410 and body.get('code') in {'RESET_TOKEN_INVALID', 'RESET_TOKEN_EXPIRED', 'RESET_TOKEN_USED'}
    print(f'{"PASS" if ok_token else "FAIL"}: fabricated reset token refused (HTTP {status}, code={body.get("code")})')
    if not ok_token:
        return 1

    # Unknown account never issues a challenge, never sends mail, and returns a generic response.
    status, body = post('/api/auth/forgot-password/request', {'identifier': missing_account})
    ok_generic = status == 200 and body.get('code') == 'RESET_REQUEST_ACCEPTED' and body.get('success') is True
    print(f'{"PASS" if ok_generic else "FAIL"}: unknown account receives generic request response (HTTP {status}, code={body.get("code")})')
    if not ok_generic:
        return 1

    print('RESULT: PASS (safe negative HTTP subset; genuine replay, TTL, rate limit NOT tested)')
    return 0


if __name__ == '__main__':
    try:
        sys.exit(main())
    except (urllib.error.URLError, TimeoutError, OSError, ValueError) as exc:
        print(f'REVIEW: request failed ({type(exc).__name__})')
        sys.exit(2)
