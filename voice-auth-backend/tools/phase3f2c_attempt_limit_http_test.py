"""Controlled Phase 3F2C max-attempts negative test; test account only.

Requires manually enabled PG reset on Flask localhost:5011; creates ONE genuine
OTP challenge (and sends ONE email), makes exactly FIVE guaranteed-wrong
verification attempts, and ensures the genuine OTP is blocked thereafter.
No password is modified. No token/OTP/email/credential is printed or persisted.
"""
import argparse
import getpass
import json
import sys
import urllib.error
import urllib.request

BASE = 'http://127.0.0.1:5011'
USER = 'ca_phase3f_test'
ROOT = '/api/auth/forgot-password/'


def post(route, body):
    req = urllib.request.Request(BASE + ROOT + route,
        data=json.dumps(body).encode('utf-8'),
        headers={'Content-Type': 'application/json', 'Origin': BASE}, method='POST')
    try:
        with urllib.request.urlopen(req, timeout=25) as r:
            return r.status, json.loads(r.read().decode('utf-8'))
    except urllib.error.HTTPError as exc:
        try:
            return exc.code, json.loads(exc.read().decode('utf-8'))
        except (ValueError, UnicodeError):
            return exc.code, {}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--live', action='store_true', help='Execute on localhost:5011, with explicit console confirmation.')
    args = parser.parse_args()
    if not args.live:
        parser.print_help()
        return 0

    print('Phase 3F2C: controlled 5-attempt OTP rejection (local PG; test account only)')
    print('Effects: ONE email OTP, five failed verification counters, challenge becomes unusable.')
    print('No password changes. No secrets printed or stored.')
    status, body = post('request', {})
    if (status, body.get('code')) != (400, 'IDENTIFIER_REQUIRED'):
        print(f'STOP: reset gate is not enabled/ready: HTTP {status}, code={body.get("code")}')
        return 2
    if input('Type TEST FIVE ATTEMPTS to issue ONE OTP to ca_phase3f_test: ').strip() != 'TEST FIVE ATTEMPTS':
        print('Cancelled; no OTP sent.')
        return 2
    status, body = post('request', {'identifier': USER})
    print(f'OTP request: HTTP {status}, code={body.get("code")}')
    if (status, body.get('code')) != (200, 'RESET_REQUEST_ACCEPTED'):
        print('STOP: OTP request not accepted.')
        return 2
    print('IMPORTANT: this public response is generic, even when account is rate-limited.')
    otp = getpass.getpass('Enter ONLY the latest 6-digit OTP received by email (hidden): ').strip()
    if len(otp) != 6 or not otp.isascii() or not otp.isdigit():
        print('STOP: Invalid OTP format. No verification attempted.')
        return 2
    # Five different codes, all guaranteed not equal to the actual OTP.
    wrong = [f'{(int(otp)+i) % 1000000:06d}' for i in range(1, 6)]
    for n, code in enumerate(wrong, 1):
        status, body = post('verify', {'identifier': USER, 'code': code})
        result = body.get('code')
        expected = (400, 'RESET_CODE_INVALID') if n < 5 else (410, 'RESET_ATTEMPTS_EXCEEDED')
        ok = (status, result) == expected and not body.get('reset_token')
        print(f'{"PASS" if ok else "FAIL"}: wrong OTP #{n} HTTP {status}, code={result}')
        if not ok:
            print('STOP: unexpected response, no more attempts made.')
            return 1

    status, body = post('verify', {'identifier': USER, 'code': otp})
    otp = None
    ok = (status, body.get('code')) == (410, 'RESET_ATTEMPTS_EXCEEDED') and not body.get('reset_token')
    print(f'{"PASS" if ok else "FAIL"}: genuine OTP blocked after five failures: HTTP {status}, code={body.get("code")}')
    if not ok:
        print('STOP: check backend behavior; do not reset password or retry automatically.')
        return 1
    print('RESULT: PASS (max 5 OTP attempts; no password modified).')
    return 0


if __name__ == '__main__':
    try:
        sys.exit(main())
    except (urllib.error.URLError, OSError, ValueError, TimeoutError) as exc:
        print(f'REVIEW: transport or parsing error ({type(exc).__name__}); do not retry automatically.')
        sys.exit(2)
