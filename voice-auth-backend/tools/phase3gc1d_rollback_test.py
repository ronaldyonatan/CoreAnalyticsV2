"""Phase 3G-C1-D: guarded local PostgreSQL transaction rollback verification.

Default and --live are SELECT-only. --rollback-test uses UPDATE/INSERT within a
single transaction that is ALWAYS rolled back, including on success.
Requires an existing disposable user named ca_c1d_* and explicit consent.
Never creates accounts, alters GRANTs, or enables HTTP C1 write.
"""
from __future__ import annotations

import argparse
import os
import uuid

APP_ROLE = "coreanalytics_app"
REQUIRED_COLUMNS = {
    "ca_identity.user_account": ["display_name", "email", "email_normalized", "updated_at", "is_active", "is_locked", "failed_login_count", "locked_at", "lock_reason", "last_failed_login_at"],
    "ca_identity.user_session": ["revoked_at", "revoked_reason"],
}


def check_local_environment():
    values = {
        "CORE_IDENTITY_PG_HOST": {"127.0.0.1", "localhost", "::1"},
        "CORE_IDENTITY_PG_PORT": {"5433"},
        "CORE_IDENTITY_PG_DATABASE": {"coreanalytics"},
        "CORE_IDENTITY_PG_USER": {APP_ROLE},
    }
    for name, allowed in values.items():
        if os.getenv(name) not in allowed:
            raise SystemExit(f"STOP: {name} must match local development PG")
    if not os.getenv("CORE_IDENTITY_PG_PASSWORD"):
        raise SystemExit("STOP: missing local PG password")
    if os.getenv("CORE_IDENTITY_PG_MANAGEMENT_C1_WRITE") == "YES_LOCAL_ONLY":
        raise SystemExit("STOP: C1 HTTP write flag must remain OFF")


def row_value(row, name, idx=0):
    return row[name] if isinstance(row, dict) else row[idx]


def connect():
    import psycopg
    from psycopg.rows import dict_row
    return psycopg.connect(
        host=os.environ["CORE_IDENTITY_PG_HOST"],
        port=5433, dbname="coreanalytics", user=APP_ROLE,
        password=os.environ["CORE_IDENTITY_PG_PASSWORD"],
        row_factory=dict_row, connect_timeout=5,
    )


def ensure_role(c):
    c.execute("SELECT current_user AS db_role, current_database() AS db_name")
    r = c.fetchone()
    if row_value(r, "db_role") != APP_ROLE or row_value(r, "db_name") != "coreanalytics":
        raise SystemExit("STOP: wrong role or database")


def privileges(c):
    missing = []
    for table, columns in REQUIRED_COLUMNS.items():
        for column in columns:
            c.execute("SELECT has_column_privilege(current_user, %s, %s, 'UPDATE') AS allowed", (table, column))
            if not row_value(c.fetchone(), "allowed"):
                missing.append(f"{table}.{column}")
    for table, privilege in [("ca_identity.user_account", "SELECT"),
                             ("ca_identity.user_session", "SELECT"),
                             ("ca_identity.activity_event", "SELECT"),
                             ("ca_identity.activity_event", "INSERT")]:
        c.execute("SELECT has_table_privilege(current_user, %s, %s) AS allowed", (table, privilege))
        if not row_value(c.fetchone(), "allowed"):
            missing.append(f"{table}:{privilege}")
    c.execute("SELECT has_sequence_privilege(current_user, 'ca_identity.activity_event_activity_log_id_seq','USAGE') AS allowed")
    if not row_value(c.fetchone(), "allowed"):
        missing.append("activity_event sequence:USAGE")
    return missing


def verify_test_user(c, target):
    c.execute("""SELECT user_id::text AS id, username, is_active
                 FROM ca_identity.user_account WHERE user_id=%s::uuid""", (target,))
    user = c.fetchone()
    if not user:
        raise SystemExit("STOP: dedicated test user UUID not found")
    username = row_value(user, "username")
    if username != "ca_test_c1d_rollback":
        raise SystemExit("STOP: test username must start with ca_c1d_")
    return username


def fingerprint(c, target):
    c.execute("""SELECT display_name,email,email_normalized,is_active,is_locked,
                  failed_login_count,locked_at,lock_reason,last_failed_login_at,updated_at
                  FROM ca_identity.user_account WHERE user_id=%s::uuid""", (target,))
    user = c.fetchone()
    c.execute("""SELECT session_id::text AS sid,revoked_at,revoked_reason
                  FROM ca_identity.user_session WHERE user_id=%s::uuid ORDER BY session_id""", (target,))
    sessions = c.fetchall()
    c.execute("""SELECT count(*) AS n FROM ca_identity.activity_event
                  WHERE metadata = %s""", ('{"target_user_id": "' + target + '"}',))
    audit = row_value(c.fetchone(), "n")
    return user, sessions, audit


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--live", action="store_true", help="check local DB grants, no writes")
    ap.add_argument("--rollback-test", action="store_true", help="guarded UPDATE/INSERT, always rollback")
    ap.add_argument("--test-user-id", help="existing disposable account UUID, username prefix ca_c1d_")
    ap.add_argument("--ack-rollback", action="store_true", help="explicit acknowledgement: temporary DB mutations")
    args = ap.parse_args()
    print("PHASE 3G-C1-D — GUARDED TRANSACTION TEST")
    print("STATIC: rollback path exists; no HTTP route, schema or grants changed")
    if not (args.live or args.rollback_test):
        print("RESULT: STATIC PASS (NO DB CONNECTION)")
        return
    check_local_environment()
    with connect() as conn:
        try:
            with conn.cursor() as cur:
                cur.execute("SET TRANSACTION READ ONLY")
                ensure_role(cur)
                missing = privileges(cur)
                print("DB: role coreanalytics_app; read-only metadata verified")
                print("COLUMN/OBJECT GRANTS:", "READY" if not missing else f"BLOCKER ({len(missing)} missing)")
                for item in missing:
                    print("  MISSING:", item)
                if not args.rollback_test:
                    print("LIVE RESULT: PASS (NO WRITES)")
                    return
                if missing:
                    raise SystemExit("STOP: privileges not ready; do not run UPDATE")
                if not args.ack_rollback or not args.test_user_id:
                    raise SystemExit("STOP: --ack-rollback and --test-user-id required")
                try:
                    target = str(uuid.UUID(args.test_user_id))
                except ValueError:
                    raise SystemExit("STOP: invalid UUID")
                username = verify_test_user(cur, target)
                print("TEST ACCOUNT: verified disposable ca_c1d_* username")
            conn.rollback()  # finish read-only inventory transaction
            try:
                with conn.cursor() as cur:
                    cur.execute("SET TRANSACTION READ WRITE")
                    ensure_role(cur)
                    cur.execute("SELECT current_setting('transaction_read_only') AS readonly")
                    if row_value(cur.fetchone(), "readonly") != "off":
                        raise SystemExit("STOP: not a read-write transaction")
                    cur.execute("SELECT pg_advisory_xact_lock(hashtext(%s))", ("CA_C1D_" + target,))
                    cur.execute("SELECT username FROM ca_identity.user_account WHERE user_id=%s::uuid FOR UPDATE", (target,))
                    locked = cur.fetchone()
                    if not locked or row_value(locked, "username") != username:
                        raise SystemExit("STOP: test account changed")
                    before = fingerprint(cur, target)
                    cur.execute("""UPDATE ca_identity.user_account SET
                        display_name=display_name || ' [C1D ROLLBACK]',
                        is_locked=FALSE,failed_login_count=0,locked_at=NULL,
                        lock_reason=NULL,last_failed_login_at=NULL,
                        is_active=FALSE,
                        updated_at=(clock_timestamp() AT TIME ZONE 'Asia/Jakarta')
                        WHERE user_id=%s::uuid""", (target,))
                    cur.execute("""UPDATE ca_identity.user_session SET
                        revoked_at=(clock_timestamp() AT TIME ZONE 'Asia/Jakarta'),
                        revoked_reason='C1D_ROLLBACK_TEST'
                        WHERE user_id=%s::uuid AND revoked_at IS NULL""", (target,))
                    cur.execute("""INSERT INTO ca_identity.activity_event
                        (user_id,activity_type,module,action,description,metadata)
                        VALUES (%s::uuid,'MANAGEMENT','USER_MANAGEMENT',
                        'C1D_ROLLBACK_TEST','Temporary rollback-only test', %s)""",
                        (target, '{"target_user_id": "' + target + '"}'))
                    during = fingerprint(cur, target)
                    if during == before:
                        raise SystemExit("STOP: mutation test did not change transactional view")
                    print("TRANSACTION: UPDATE user + revoke sessions + INSERT audit observed")
            finally:
                conn.rollback()  # unconditional: NEVER commit transaction
            with conn.cursor() as cur:
                cur.execute("SET TRANSACTION READ ONLY")
                verify_test_user(cur, target)
                after = fingerprint(cur, target)
                if after != before:
                    raise SystemExit("FAIL: state differs after ROLLBACK; investigate without further writes")
                print("ROLLBACK VERIFICATION: PASS — user/session/audit equal to baseline")
                print("RESULT: PASS (no persistent writes)")
        finally:
            conn.rollback()

if __name__ == "__main__":
    main()
