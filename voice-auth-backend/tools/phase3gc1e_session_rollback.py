"""C1-E disposable-session rollback validation. No changes persist.

Default: static mode, no database. --live: read-only preflight.
--rollback-test: temporary INSERT session + UPDATE revoke + INSERT audit,
then unconditional ROLLBACK; verifies no persistent records. Never enables HTTP writes.
"""
from __future__ import annotations

import argparse
import os
import uuid

USERNAME = "ca_test_c1d_rollback"
ROLE = "coreanalytics_app"
HOSTS = {"127.0.0.1", "localhost", "::1"}


def verify_env():
    required = {
        "CORE_IDENTITY_PG_HOST": HOSTS,
        "CORE_IDENTITY_PG_PORT": {"5433"},
        "CORE_IDENTITY_PG_DATABASE": {"coreanalytics"},
        "CORE_IDENTITY_PG_USER": {ROLE},
    }
    for key, allowed in required.items():
        if os.getenv(key) not in allowed:
            raise SystemExit(f"STOP: {key} not configured for local development")
    if not os.getenv("CORE_IDENTITY_PG_PASSWORD"):
        raise SystemExit("STOP: PostgreSQL password not configured")
    if os.getenv("CORE_IDENTITY_PG_MANAGEMENT_C1_WRITE") == "YES_LOCAL_ONLY":
        raise SystemExit("STOP: disable HTTP C1 write flag before testing")


def connect():
    import psycopg
    from psycopg.rows import dict_row
    return psycopg.connect(
        host=os.environ["CORE_IDENTITY_PG_HOST"], port=5433,
        dbname="coreanalytics", user=ROLE,
        password=os.environ["CORE_IDENTITY_PG_PASSWORD"],
        row_factory=dict_row, connect_timeout=5,
    )


def role_guard(cur):
    cur.execute("SELECT current_user AS db_role, current_database() AS db_name")
    row = cur.fetchone()
    if row["db_role"] != ROLE or row["db_name"] != "coreanalytics":
        raise SystemExit("STOP: unexpected database role or database")


def fetch_guard(cur):
    # Unique indexed username from existing phase; require exactly one disposable user.
    cur.execute("""SELECT user_id::text AS id, username, password_hash, is_active
                   FROM ca_identity.user_account WHERE username=%s""", (USERNAME,))
    rows = cur.fetchall()
    if len(rows) != 1 or rows[0]["username"] != USERNAME:
        raise SystemExit("STOP: disposable test account missing/ambiguous")
    user = rows[0]
    if user["password_hash"] is not None or user["is_active"] is not False:
        raise SystemExit("STOP: test account must remain inactive with NULL password")
    cur.execute("SELECT count(*) AS n FROM ca_identity.user_group_member WHERE user_id=%s::uuid", (user["id"],))
    if cur.fetchone()["n"] != 0:
        raise SystemExit("STOP: test user has group membership")
    cur.execute("SELECT count(*) AS n FROM ca_identity.user_session WHERE user_id=%s::uuid", (user["id"],))
    if cur.fetchone()["n"] != 0:
        raise SystemExit("STOP: test user has existing sessions")
    return user["id"]


def baseline(cur, uid, marker):
    cur.execute("SELECT count(*) AS n FROM ca_identity.user_session WHERE user_id=%s::uuid", (uid,))
    sessions = cur.fetchone()["n"]
    cur.execute("SELECT count(*) AS n FROM ca_identity.activity_event WHERE metadata=%s", (marker,))
    audit = cur.fetchone()["n"]
    return sessions, audit


def grants(cur):
    queries = [
        ("session INSERT", "SELECT has_table_privilege(current_user, 'ca_identity.user_session', 'INSERT') AS ok"),
        ("session SELECT", "SELECT has_table_privilege(current_user, 'ca_identity.user_session', 'SELECT') AS ok"),
        ("session revoked_at UPDATE", "SELECT has_column_privilege(current_user,'ca_identity.user_session','revoked_at','UPDATE') AS ok"),
        ("session revoked_reason UPDATE", "SELECT has_column_privilege(current_user,'ca_identity.user_session','revoked_reason','UPDATE') AS ok"),
        ("audit INSERT", "SELECT has_table_privilege(current_user,'ca_identity.activity_event','INSERT') AS ok"),
        ("audit SELECT", "SELECT has_table_privilege(current_user,'ca_identity.activity_event','SELECT') AS ok"),
        ("audit sequence", "SELECT has_sequence_privilege(current_user,'ca_identity.activity_event_activity_log_id_seq','USAGE') AS ok"),
    ]
    missing = []
    for label, sql in queries:
        cur.execute(sql)
        if cur.fetchone()["ok"] is not True:
            missing.append(label)
    return missing


def main():
    parser = argparse.ArgumentParser()
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--live", action="store_true", help="read-only preflight")
    mode.add_argument("--rollback-test", action="store_true", help="temporary session/audit mutations, ALWAYS rollback")
    parser.add_argument("--ack-rollback", action="store_true", help="acknowledge temporary SQL writes")
    args = parser.parse_args()
    print("PHASE 3G-C1-E — DISPOSABLE SESSION / AUDIT ROLLBACK")
    if not (args.live or args.rollback_test):
        print("STATIC PASS: no database connection or writes")
        return
    verify_env()
    if args.rollback_test and not args.ack_rollback:
        raise SystemExit("STOP: --ack-rollback required")

    conn = connect()
    try:
        with conn.cursor() as cur:
            cur.execute("SET TRANSACTION READ ONLY")
            role_guard(cur)
            uid = fetch_guard(cur)
            missing = grants(cur)
            print("ROLE: coreanalytics_app; disposable account: verified")
            if missing:
                print("GRANTS BLOCKED:", ", ".join(missing))
                raise SystemExit("STOP: missing minimum privileges")
            print("GRANTS: READY")
            if args.live:
                print("LIVE RESULT: PASS (READ ONLY; NO WRITES)")
                return
        conn.rollback()
        run_id = str(uuid.uuid4())
        metadata = '{"c1e_rollback_marker":"' + run_id + '"}'
        session_id = str(uuid.uuid4())
        try:
            with conn.cursor() as cur:
                cur.execute("SET TRANSACTION READ WRITE")
                role_guard(cur)
                cur.execute("SELECT current_setting('transaction_read_only') AS ro")
                if cur.fetchone()["ro"] != "off":
                    raise SystemExit("STOP: transaction not writable")
                cur.execute("SELECT pg_advisory_xact_lock(hashtext(%s))", ("CA_C1E_" + uid,))
                # Guard again under a row-level lock to prevent a race with concurrent updates.
                cur.execute("SELECT username FROM ca_identity.user_account WHERE user_id=%s::uuid FOR UPDATE", (uid,))
                account = cur.fetchone()
                if not account or account["username"] != USERNAME:
                    raise SystemExit("STOP: account changed")
                if fetch_guard(cur) != uid:
                    raise SystemExit("STOP: account guard changed")
                before = baseline(cur, uid, metadata)
                if before != (0, 0):
                    raise SystemExit("STOP: unexpected preexisting fixture state")
                # A random unreachable token hash; account remains inactive and fixture never commits.
                cur.execute("""INSERT INTO ca_identity.user_session
                    (session_id,user_id,session_token_hash,auth_method,last_activity_at,expires_at)
                    VALUES (%s::uuid,%s::uuid,%s,'PASSWORD',
                            (clock_timestamp() AT TIME ZONE 'Asia/Jakarta'),
                            (clock_timestamp() AT TIME ZONE 'Asia/Jakarta') + interval '5 minutes')""",
                    (session_id, uid, "C1E_TEST_" + uuid.uuid4().hex))
                cur.execute("""UPDATE ca_identity.user_session SET
                        revoked_at=(clock_timestamp() AT TIME ZONE 'Asia/Jakarta'),
                        revoked_reason='C1E_ROLLBACK_TEST'
                    WHERE session_id=%s::uuid AND user_id=%s::uuid AND revoked_at IS NULL
                    RETURNING session_id::text AS id, revoked_at, revoked_reason""",
                    (session_id, uid))
                changed = cur.fetchone()
                if not changed or changed["id"] != session_id or changed["revoked_at"] is None:
                    raise SystemExit("FAIL: session not revoked inside transaction")
                cur.execute("""INSERT INTO ca_identity.activity_event
                    (user_id,activity_type,module,action,description,metadata)
                    VALUES (%s::uuid,'MANAGEMENT','USER_MANAGEMENT',
                            'C1E_ROLLBACK_TEST','Temporary session revocation test',%s)""",
                    (uid, metadata))
                during = baseline(cur, uid, metadata)
                if during != (1, 1):
                    raise SystemExit("FAIL: session/audit fixture not visible within transaction")
                print("IN-TRANSACTION: session inserted, revoked and audited — PASS")
        finally:
            conn.rollback()  # ALWAYS, even if an exception/constraint fails.
        with conn.cursor() as cur:
            cur.execute("SET TRANSACTION READ ONLY")
            role_guard(cur)
            after = baseline(cur, uid, metadata)
            if after != (0, 0):
                raise SystemExit("FAIL: session/audit records persisted after rollback")
            print("ROLLBACK: no session or audit persisted — PASS")
            print("RESULT: PASS (NO PERSISTENT WRITES)")
    finally:
        conn.rollback()
        conn.close()


if __name__ == "__main__":
    main()
