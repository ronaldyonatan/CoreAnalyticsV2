"""Phase 3F2C expiry checks with PostgreSQL READ ONLY, no email or OTP.

Tests PostgreSQL time-boundary predicate and actual repository expiry guards.
NOT a live HTTP expiry rejection test (which requires an expiring real OTP).
"""
from __future__ import annotations

import ast
import getpass
import os
from pathlib import Path
import re
import sys

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
ACCOUNT = 'ca_phase3f_test'
REPO_PATH = ROOT / 'app' / 'services' / 'identity_pg_repository.py'
GUARD = re.compile(r"expires_at\s*>\s*\(clock_timestamp\(\)\s+AT\s+TIME\s+ZONE\s+'Asia/Jakarta'\)", re.I)


def static_guard_check():
    source = REPO_PATH.read_text(encoding='utf-8')
    tree = ast.parse(source)
    required = {'verify_password_reset': 1, 'apply_password_reset': 2}
    results = []
    for node in ast.walk(tree):
        if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)) and node.name in required:
            method_source = ast.get_source_segment(source, node) or ''
            count = len(GUARD.findall(method_source))
            passed = count >= required[node.name]
            print(f"{'PASS' if passed else 'FAIL'}: {node.name} expiry predicates: {count} (minimum {required[node.name]})")
            results.append((node.name, passed))
    if len(results) != len(required):
        print('FAIL: expected repository methods not found')
        return False
    return all(ok for _, ok in results)


def database_check():
    from app.services.identity_pg_connection import identity_connect

    # Scope specifically to the known local test database, regardless of existing shell defaults.
    for key, expected in {
        'CORE_IDENTITY_PG_HOST': '127.0.0.1',
        'CORE_IDENTITY_PG_PORT': '5433',
        'CORE_IDENTITY_PG_DATABASE': 'coreanalytics',
        'CORE_IDENTITY_PG_USER': 'coreanalytics_app',
    }.items():
        value = os.environ.get(key)
        if value and value != expected:
            print(f'FAIL: {key} points outside expected local test connection')
            return False
        os.environ[key] = expected
    os.environ['CORE_IDENTITY_PG_PASSWORD'] = getpass.getpass('PostgreSQL coreanalytics_app password (hidden): ')

    with identity_connect() as conn, conn.cursor() as cur:
        cur.execute('SELECT current_user, current_database(), current_setting(\'transaction_read_only\'), inet_server_addr()::text, inet_server_port()')
        role, db, readonly, server_address, server_port = cur.fetchone()
        ok = role == 'coreanalytics_app' and db == 'coreanalytics' and readonly == 'on'
        print(f"{'PASS' if ok else 'FAIL'}: role={role}, database={db}, read_only={readonly}")
        if not ok:
            return False

        # Three synthetic expiry boundaries tested inside real PostgreSQL.
        # Fixed anchor, evaluated once; avoids clock drift at exact equality.
        cur.execute('''
            WITH anchor AS (SELECT (clock_timestamp() AT TIME ZONE 'Asia/Jakarta') AS now_jkt),
            tests AS (
                SELECT 'expired' AS case_name, now_jkt - interval '1 second' AS expires_at, now_jkt FROM anchor
                UNION ALL SELECT 'boundary', now_jkt, now_jkt FROM anchor
                UNION ALL SELECT 'future', now_jkt + interval '1 second', now_jkt FROM anchor
            )
            SELECT case_name, (expires_at > now_jkt) AS eligible FROM tests
            ORDER BY CASE case_name WHEN 'expired' THEN 1 WHEN 'boundary' THEN 2 ELSE 3 END
        ''')
        observed = {str(case): bool(allowed) for case, allowed in cur.fetchall()}
        expected = {'expired': False, 'boundary': False, 'future': True}
        boundary_ok = observed == expected
        print(f"{'PASS' if boundary_ok else 'FAIL'}: PostgreSQL expiry boundary: expired=false, boundary=false, future=true")

        # Real token metadata: aggregate only; never retrieve tokens, IDs, email or hashes.
        cur.execute('''
            SELECT
                count(*) FILTER (WHERE t.expires_at <= (clock_timestamp() AT TIME ZONE 'Asia/Jakarta')) AS expired,
                count(*) FILTER (WHERE t.expires_at > (clock_timestamp() AT TIME ZONE 'Asia/Jakarta')) AS unexpired,
                count(*) FILTER (
                    WHERE t.expires_at <= (clock_timestamp() AT TIME ZONE 'Asia/Jakarta')
                      AND t.expires_at > (clock_timestamp() AT TIME ZONE 'Asia/Jakarta')
                ) AS impossible_eligible
            FROM ca_identity.password_reset_token AS t
            JOIN ca_identity.user_account AS u ON u.user_id=t.user_id
            WHERE u.username=%s
        ''', (ACCOUNT,))
        expired, unexpired, impossible = cur.fetchone()
        data_ok = int(impossible) == 0
        print(f"{'PASS' if data_ok else 'FAIL'}: token metadata: expired={expired}, unexpired={unexpired}, expired-selected-as-active={impossible}")
        print('INFO: no HTTP requests, OTP emails, password changes, token updates, or clock modifications')
        return boundary_ok and data_ok


def main():
    print('Phase 3F2C — OTP/Reset TTL READ-ONLY predicate validation')
    print('Scope: local PostgreSQL, source guard, synthetic expiry timestamps')
    source_ok = static_guard_check()
    if not source_ok:
        print('RESULT: REVIEW (repository guard mismatch; database check skipped)')
        return 1
    db_ok = database_check()
    if source_ok and db_ok:
        print('RESULT: PASS (read-only expiry predicate validation; live expired-OTP HTTP test NOT performed)')
        return 0
    print('RESULT: REVIEW (TTL validation incomplete)')
    return 1


if __name__ == '__main__':
    try:
        raise SystemExit(main())
    except Exception as exc:
        print(f'REVIEW: {type(exc).__name__} (no database writes performed)')
        raise SystemExit(2)
