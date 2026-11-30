"""C1-C transaction readiness audit. No mutations, no grants, no secrets printed.
Run with --live to inspect local PostgreSQL, using existing app env credentials.
"""
from __future__ import annotations
import argparse
import ast
import os
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
REPO = ROOT / 'app/services/management_pg_write_repository.py'
ROUTES = ROOT / 'app/routes/management_api.py'


def _fields(row, *names):
    """Read by column name for dict_row, or by position for tuple cursors."""
    if isinstance(row, dict):
        return tuple(row[name] for name in names)
    return tuple(row[i] for i in range(len(names)))


def main():
    p = argparse.ArgumentParser()
    p.add_argument('--live', action='store_true', help='read-only local database metadata')
    args = p.parse_args()
    print('PHASE 3G-C1-C — TRANSACTION READINESS (NO WRITES)')
    if not REPO.is_file() or not ROUTES.is_file():
        raise SystemExit('FAIL: expected source files missing; run from installed package')
    repo = REPO.read_text(encoding='utf-8')
    route = ROUTES.read_text(encoding='utf-8')
    ast.parse(repo); ast.parse(route)
    print('PASS: source parses')
    tests = {
        'three repository operations': all(f'def {x}(' in repo for x in ('update_user_profile','set_user_active','unlock_user')),
        'transaction scoped repository': 'with _write_conn() as c:' in repo,
        'audit insert present': 'INSERT INTO ca_identity.activity_event' in repo,
        'session revocation present': 'UPDATE ca_identity.user_session' in repo,
        'email normalized unique index referenced': 'ux_core_user_email_normalized_ci' in repo,
        'C1 localhost/CSRF guard present': '_c1_http_guard' in route and 'X-CA-C1-CSRF' in route,
        'C1 dedicated feature gate present': 'CORE_IDENTITY_PG_MANAGEMENT_C1_WRITE' in repo,
    }
    for label, ok in tests.items():
        print(('PASS' if ok else 'FAIL') + ': ' + label)
    if not all(tests.values()):
        raise SystemExit('STOP: static prerequisites missing')
    if not args.live:
        print('STATIC RESULT: PASS; no database connections or writes')
        return
    expected = {
        'CORE_IDENTITY_PG_HOST': {'127.0.0.1', 'localhost', '::1'},
        'CORE_IDENTITY_PG_PORT': {'5433'},
        'CORE_IDENTITY_PG_DATABASE': {'coreanalytics'},
        'CORE_IDENTITY_PG_USER': {'coreanalytics_app'},
    }
    for key, acceptable in expected.items():
        if os.getenv(key) not in acceptable:
            raise SystemExit(f'STOP: {key} not set to intended local development target')
    if not os.getenv('CORE_IDENTITY_PG_PASSWORD'):
        raise SystemExit('STOP: missing PostgreSQL credential in environment')
    if os.getenv('CORE_IDENTITY_PG_MANAGEMENT_C1_WRITE') == 'YES_LOCAL_ONLY':
        raise SystemExit('STOP: disable C1 write flag for this audit')
    from app.services.identity_pg_repository import _connect
    with _connect() as conn:
        with conn.cursor() as cur:
            cur.execute('SET TRANSACTION READ ONLY')
            cur.execute("SELECT current_user AS db_role, current_setting('transaction_read_only') AS read_only")
            row = cur.fetchone()
            role, readonly = _fields(row, 'db_role', 'read_only')
            if role != 'coreanalytics_app' or readonly != 'on':
                raise SystemExit('STOP: wrong DB role or read-only transaction not active')
            print('PASS: connected as coreanalytics_app, transaction_read_only=on')
            cur.execute('''SELECT
                has_table_privilege(current_user,'ca_identity.user_account','SELECT') AS user_read,
                has_table_privilege(current_user,'ca_identity.user_account','UPDATE') AS user_update,
                has_table_privilege(current_user,'ca_identity.user_session','UPDATE') AS session_update,
                has_table_privilege(current_user,'ca_identity.activity_event','INSERT') AS audit_insert,
                has_sequence_privilege(current_user,'ca_identity.activity_event_activity_log_id_seq','USAGE') AS seq_usage''')
            user_read, user_update, session_update, audit_insert, seq_usage = _fields(cur.fetchone(), 'user_read', 'user_update', 'session_update', 'audit_insert', 'seq_usage')
            print('USER_SELECT:', 'PASS' if user_read else 'BLOCKER')
            print('USER_UPDATE:', 'READY' if user_update else 'BLOCKER — missing UPDATE privilege (expected at C1-B)')
            print('SESSION_UPDATE:', 'READY' if session_update else 'BLOCKER — missing UPDATE privilege (expected at C1-B)')
            print('AUDIT_INSERT:', 'READY' if audit_insert else 'BLOCKER')
            print('AUDIT_SEQUENCE_USAGE:', 'READY' if seq_usage else 'BLOCKER')
            cur.execute('''SELECT indexname FROM pg_indexes
                WHERE schemaname='ca_identity' AND tablename='user_account'
                AND indexname IN ('pk_core_user','uq_core_user_username_ci','ux_core_user_email_normalized_ci')''')
            indexes = {_fields(r, 'indexname')[0] for r in cur.fetchall()}
            print('IDENTITY_UNIQUE_INDEXES:', f'{len(indexes)}/3')
            cur.execute('''SELECT COUNT(*) AS total_users,
                COUNT(*) FILTER (WHERE email_normalized IS NULL) AS null_normalized_emails,
                COUNT(email_normalized) - COUNT(DISTINCT lower(email_normalized)) AS duplicate_normalized_emails
                FROM ca_identity.user_account''')
            total, null_norm, duplicate_norm = _fields(cur.fetchone(), 'total_users', 'null_normalized_emails', 'duplicate_normalized_emails')
            print('TOTAL_USERS:', total, 'NULL_NORMALIZED_EMAILS:', null_norm, 'DUPLICATE_NORMALIZED_EMAILS:', duplicate_norm)
            cur.execute('''SELECT is_identity, identity_generation FROM information_schema.columns
                WHERE table_schema='ca_identity' AND table_name='activity_event' AND column_name='activity_log_id' ''')
            r = cur.fetchone()
            print('AUDIT_IDENTITY:', 'READY' if r and _fields(r, 'is_identity')[0]=='YES' else 'BLOCKER')
    print('LIVE RESULT: READ-ONLY AUDIT COMPLETED (no UPDATE / INSERT / DELETE / GRANT)')
    print('NEXT: dedicated test identity + reviewed column-level GRANT + rollback tests (separate controlled stage)')

if __name__ == '__main__':
    main()
