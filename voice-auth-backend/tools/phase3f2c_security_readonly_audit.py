"""Phase 3F2C: non-mutating local Postgres reset audit and disabled-route checks.

No OTP generation, no email, no secrets, no password updates and no token replay.
Requires PostgreSQL preview endpoint gate to remain DISABLED on port 5011.
"""
from __future__ import annotations

import argparse
import getpass
import json
import os
from pathlib import Path
import sys
import urllib.error
import urllib.request

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))


def check_http() -> bool:
    print("\n[HTTP] Checking disabled routes on localhost:5011 (no OTP request)")
    base = "http://127.0.0.1:5011"
    routes = [
        "/api/auth/forgot-password/request",
        "/api/auth/forgot-password/verify",
        "/api/auth/forgot-password/reset",
    ]
    ok = True
    for route in routes:
        request = urllib.request.Request(
            base + route,
            data=b"{}",
            headers={"Content-Type": "application/json"},
            method="POST",
        )
        try:
            with urllib.request.urlopen(request, timeout=6) as resp:
                status = resp.status
                payload = json.loads(resp.read())
        except urllib.error.HTTPError as exc:
            status = exc.code
            try:
                payload = json.loads(exc.read())
            except ValueError:
                payload = {}
        except (urllib.error.URLError, TimeoutError) as exc:
            print(f"REVIEW: {route} unreachable ({type(exc).__name__})")
            ok = False
            continue
        passed = status == 503 and payload.get("code") == "PG_PASSWORD_RESET_DISABLED"
        print(f"{'PASS' if passed else 'REVIEW'}: {route}: HTTP {status}, {payload.get('code', '<none>')}")
        ok &= passed
    return ok


def check_database() -> bool:
    print("\n[DATABASE] Aggregated metadata only (READ ONLY)")
    from app.services.identity_pg_connection import identity_connect

    # Take the credential interactively so an old/wrong shell variable cannot silently
    # connect to a different session. Never print it or write it to a file.
    os.environ.setdefault("CORE_IDENTITY_PG_HOST", "127.0.0.1")
    os.environ.setdefault("CORE_IDENTITY_PG_PORT", "5433")
    os.environ.setdefault("CORE_IDENTITY_PG_DATABASE", "coreanalytics")
    os.environ.setdefault("CORE_IDENTITY_PG_USER", "coreanalytics_app")
    pwd = getpass.getpass("PostgreSQL coreanalytics_app password: ")
    os.environ["CORE_IDENTITY_PG_PASSWORD"] = pwd
    del pwd

    with identity_connect() as conn:
        with conn.cursor() as cur:
            cur.execute("SELECT current_user, current_database(), current_setting('transaction_read_only')")
            user, database, readonly = cur.fetchone()
            safe = user == "coreanalytics_app" and database == "coreanalytics" and readonly == "on"
            print(f"{'PASS' if safe else 'FAIL'}: role={user}, database={database}, read_only={readonly}")
            if not safe:
                return False
            cur.execute("""
              SELECT count(*), count(*) FILTER (WHERE is_active AND NOT is_locked),
                     count(*) FILTER (WHERE email IS NOT NULL AND email_normalized=lower(trim(email)))
              FROM ca_identity.user_account
              WHERE username='ca_phase3f_test'
            """)
            n, eligible, normalized = cur.fetchone()
            account_ok = n == eligible == normalized == 1
            print(f"{'PASS' if account_ok else 'REVIEW'}: test account exists/active/unlocked/email-normalized (count={n})")
            cur.execute("""
              SELECT
                count(*) AS total,
                count(*) FILTER (WHERE used_at IS NOT NULL) AS used,
                count(*) FILTER (WHERE revoked_at IS NOT NULL) AS revoked,
                count(*) FILTER (WHERE verification_attempts > 5) AS over_attempts,
                count(*) FILTER (WHERE expires_at <= created_at) AS invalid_ttl,
                count(*) FILTER (WHERE reset_session_hash IS NOT NULL AND verified_at IS NULL) AS unverified_digest,
                count(*) FILTER (WHERE used_at IS NOT NULL AND verified_at IS NULL) AS used_without_verification,
                count(*) FILTER (WHERE used_at IS NOT NULL AND revoked_at IS NOT NULL) AS used_and_revoked,
                count(*) FILTER (WHERE verified_at IS NOT NULL AND used_at IS NULL AND revoked_at IS NULL
                  AND expires_at > (clock_timestamp() AT TIME ZONE 'Asia/Jakarta')) AS live_verified,
                count(*) FILTER (WHERE verified_at IS NULL AND used_at IS NULL AND revoked_at IS NULL
                  AND expires_at > (clock_timestamp() AT TIME ZONE 'Asia/Jakarta')) AS live_otp
              FROM ca_identity.password_reset_token
              WHERE user_id=(SELECT user_id FROM ca_identity.user_account WHERE username='ca_phase3f_test')
            """)
            (total, used, revoked, over_attempts, invalid_ttl, unverified_digest,
             used_without_verification, used_and_revoked, live_verified, live_otp) = cur.fetchone()
            print(f"INFO: test-account token rows={total}, used={used}, revoked={revoked}, live_otp={live_otp}, live_verified={live_verified}")
            checks = {
                'attempt count <=5': over_attempts == 0,
                'reset expiry after creation': invalid_ttl == 0,
                'no reset digest before verification': unverified_digest == 0,
                'no token used without verification': used_without_verification == 0,
                'no both-used-and-revoked token': used_and_revoked == 0,
            }
            for label, passed in checks.items():
                print(f"{'PASS' if passed else 'REVIEW'}: {label}")
            if live_verified or live_otp:
                print("INFO: Some unexpired challenges remain; do not infer replay safety from metadata alone")
            print("INFO: No token hashes, OTPs, reset tokens, emails, credentials, or user IDs printed")
            return account_ok and all(checks.values())


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--http-only", action="store_true", help="Only verify that reset routes remain disabled")
    parser.add_argument("--db-only", action="store_true", help="Only read PostgreSQL token metadata")
    args = parser.parse_args()
    if args.http_only and args.db_only:
        parser.error("Choose at most one of --http-only and --db-only")
    print("Phase 3F2C — security audit (READ ONLY; reset flag MUST remain disabled)")
    results = []
    if not args.db_only:
        results.append(check_http())
    if not args.http_only:
        results.append(check_database())
    passed = all(results)
    print(f"\nRESULT: {'PASS' if passed else 'REVIEW'} (read-only audit; NOT full negative security certification)")
    return 0 if passed else 1


if __name__ == "__main__":
    raise SystemExit(main())
