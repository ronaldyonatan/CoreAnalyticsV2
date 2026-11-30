"""Phase 3F: read-only password management preflight.

No passwords, emails, usernames, tokens, hashes or user IDs are printed.
Does not send SMTP, create OTPs, or write to PostgreSQL.
"""
from __future__ import annotations

import ast
import getpass
import os
from pathlib import Path
import sys

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))


def check(cond, name, *, critical=True):
    label = 'PASS' if cond else ('BLOCKER' if critical else 'REVIEW')
    print(f'{label}: {name}')
    return bool(cond) or not critical


def static_inspect():
    service = ROOT / 'app/services/auth_service.py'
    routes = ROOT / 'app/services/auth_api.py'
    repository = ROOT / 'app/services/identity_pg_repository.py'
    checks = []
    for path in (service, routes, repository):
        checks.append(check(path.exists(), f'Exists: {path.relative_to(ROOT)}'))
        if path.exists():
            ast.parse(path.read_text(encoding='utf-8'))
    if not all(checks):
        return False
    service_src = service.read_text(encoding='utf-8')
    route_src = routes.read_text(encoding='utf-8')
    for function_name in ('change_password', 'request_password_reset', 'verify_password_reset_code', 'reset_password_with_token'):
        checks.append(check(f'def {function_name}(' in service_src, f'Existing service: {function_name}'))
    for path in ('/change-password', '/forgot-password/request', '/forgot-password/verify', '/forgot-password/reset'):
        checks.append(check(f'"{path}"' in route_src, f'Existing route: {path}'))
    # Review only: old Core API calls are expected until Phase 3F runtime implementation.
    print('INFO: Existing password management must remain blocked when PG preview is enabled until ported.')
    return all(checks)


def database_check():
    from app.services.identity_pg_connection import identity_connect

    # Avoid polluting the shell environment with a password read from stdin.
    if not os.getenv('CORE_IDENTITY_PG_PASSWORD'):
        os.environ['CORE_IDENTITY_PG_PASSWORD'] = getpass.getpass('PostgreSQL coreanalytics_app password: ')
    success = True
    with identity_connect(application_name='phase3f_password_preflight') as conn:
        with conn.cursor() as cur:
            cur.execute("SELECT current_database(), current_user, current_setting('transaction_read_only')")
            db, role, read_only = cur.fetchone()
            success &= check(db == 'coreanalytics' and role == 'coreanalytics_app' and read_only == 'on', 'Local app role; transaction READ ONLY')
            cur.execute("""
                SELECT
                    (SELECT count(*) FROM ca_identity.user_account),
                    (SELECT count(*) FROM ca_identity.password_reset_token),
                    (SELECT count(*) FROM ca_identity.user_session)
            """)
            users, resets, sessions = cur.fetchone()
            print(f'INFO: Users={users}; migrated reset rows={resets}; sessions={sessions}')
            cur.execute("""
                SELECT
                    count(*) FILTER (WHERE used_at IS NULL AND revoked_at IS NULL AND
                         expires_at > (clock_timestamp() AT TIME ZONE 'Asia/Jakarta')),
                    count(*) FILTER (WHERE verification_attempts > 5),
                    count(*) FILTER (WHERE verified_at IS NOT NULL AND reset_session_hash IS NULL),
                    count(*) FILTER (WHERE expires_at <= created_at)
                FROM ca_identity.password_reset_token
            """)
            active, attempts, verify_mismatch, invalid_ttl = cur.fetchone()
            print(f'INFO: Unconsumed nonexpired reset rows={active}; over-attempt rows={attempts}; verified-without-reset-digest rows={verify_mismatch}; invalid-TTL rows={invalid_ttl}')
            if active:
                print('REVIEW: Migrated unconsumed reset challenges may exist; invalidate stale challenges before enabling PG reset.')
            success &= check(invalid_ttl == 0, 'Reset expiry is after creation')
            cur.execute("""
                SELECT
                   has_table_privilege(current_user,'ca_identity.password_reset_token','SELECT'),
                   has_table_privilege(current_user,'ca_identity.password_reset_token','INSERT'),
                   has_column_privilege(current_user,'ca_identity.password_reset_token','verification_attempts','UPDATE'),
                   has_column_privilege(current_user,'ca_identity.password_reset_token','verified_at','UPDATE'),
                   has_column_privilege(current_user,'ca_identity.password_reset_token','reset_session_hash','UPDATE'),
                   has_column_privilege(current_user,'ca_identity.password_reset_token','used_at','UPDATE'),
                   has_column_privilege(current_user,'ca_identity.password_reset_token','revoked_at','UPDATE'),
                   has_column_privilege(current_user,'ca_identity.user_account','password_hash','UPDATE'),
                   has_column_privilege(current_user,'ca_identity.user_session','revoked_at','UPDATE')
            """)
            granted = cur.fetchone()
            success &= check(all(granted), 'Minimum reset/password/session column grants')
            cur.execute("""
                SELECT
                  has_table_privilege(current_user,'ca_identity.user_account','DELETE'),
                  has_table_privilege(current_user,'ca_identity.password_reset_token','DELETE'),
                  has_table_privilege(current_user,'ca_identity.user_session','DELETE')
            """)
            success &= check(not any(cur.fetchone()), 'No DELETE privileges on sensitive Identity tables')
            cur.execute("""
                SELECT count(*) FROM pg_indexes
                 WHERE schemaname='ca_identity' AND tablename='password_reset_token'
                   AND indexdef ILIKE '%UNIQUE%' AND indexdef ILIKE '%token_hash%'
            """)
            success &= check(cur.fetchone()[0] >= 1, 'Reset challenge token hash has unique index')
    return success


def main():
    print('Phase 3F — Native password management PRE-FLIGHT (read-only)')
    if not static_inspect():
        raise SystemExit('RESULT: FAIL')
    try:
        ok = database_check()
    except Exception as exc:
        # Do not print the original exception, because driver errors may contain connection parameters.
        print(f'BLOCKER: PostgreSQL inspection failed ({type(exc).__name__}); inspect locally without sharing credentials.')
        raise SystemExit(1) from None
    reset_secret = os.getenv('CORE_PASSWORD_RESET_SECRET', '')
    if reset_secret:
        check(len(reset_secret.strip()) >= 32, 'Reset HMAC secret length >= 32', critical=False)
    else:
        print('REVIEW: CORE_PASSWORD_RESET_SECRET is absent from this shell. Runtime reset requires the ORIGINAL secret, not a replacement.')
    print('INFO: No email sent, no reset token created, no password changed, no database writes.')
    print('RESULT:', 'PASS (preflight only; endpoints NOT migrated)' if ok else 'BLOCKED')
    if not ok:
        raise SystemExit(1)


if __name__ == '__main__':
    main()
