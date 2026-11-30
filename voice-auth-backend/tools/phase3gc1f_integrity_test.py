"""Phase 3G-C1-F: guarded PostgreSQL integrity checks, never COMMIT.

Default: static only. --live: metadata/data read-only. --rollback-test --ack-rollback:
exercise duplicate email, forced audit failure, concurrent row serialization;
all transactions are explicitly rolled back. No BEAM/Flask/HTTP calls.
"""
from __future__ import annotations

import argparse
import os
import uuid

TEST_USERNAME = "ca_test_c1d_rollback"
EXPECTED_ROLE = "coreanalytics_app"
NOW = "(clock_timestamp() AT TIME ZONE 'Asia/Jakarta')"


def config_guard():
    required = {
        "CORE_IDENTITY_PG_HOST": {"127.0.0.1", "localhost", "::1"},
        "CORE_IDENTITY_PG_PORT": {"5433"},
        "CORE_IDENTITY_PG_DATABASE": {"coreanalytics"},
        "CORE_IDENTITY_PG_USER": {EXPECTED_ROLE},
    }
    for k, allowed in required.items():
        if os.getenv(k) not in allowed:
            raise SystemExit(f"STOP: {k} must be local development setting")
    if not os.getenv("CORE_IDENTITY_PG_PASSWORD"):
        raise SystemExit("STOP: CORE_IDENTITY_PG_PASSWORD missing")
    if os.getenv("CORE_IDENTITY_PG_MANAGEMENT_C1_WRITE") == "YES_LOCAL_ONLY":
        raise SystemExit("STOP: disable HTTP C1 write flag before testing")


def connect():
    import psycopg
    from psycopg.rows import dict_row
    return psycopg.connect(
        host=os.environ["CORE_IDENTITY_PG_HOST"], port=5433,
        dbname="coreanalytics", user=EXPECTED_ROLE,
        password=os.environ["CORE_IDENTITY_PG_PASSWORD"],
        row_factory=dict_row, connect_timeout=5,
    )


def identity_guard(cur):
    cur.execute("SELECT current_user AS role, current_database() AS db")
    row = cur.fetchone()
    if row != {"role": EXPECTED_ROLE, "db": "coreanalytics"}:
        raise SystemExit("STOP: unexpected PostgreSQL role/database")


def fixture_guard(cur):
    cur.execute("""SELECT user_id::text AS id, username, password_hash, is_active,
                 is_locked, display_name, email, email_normalized, updated_at,
                 failed_login_count, locked_at, lock_reason, last_failed_login_at
                 FROM ca_identity.user_account WHERE username=%s""", (TEST_USERNAME,))
    rows = cur.fetchall()
    if len(rows) != 1 or rows[0]["username"] != TEST_USERNAME:
        raise SystemExit("STOP: fixture missing or ambiguous")
    row = rows[0]
    if row["password_hash"] is not None or row["is_active"] is not False:
        raise SystemExit("STOP: fixture must be inactive with NULL password")
    cur.execute("SELECT count(*) AS n FROM ca_identity.user_group_member WHERE user_id=%s::uuid", (row["id"],))
    if cur.fetchone()["n"] != 0:
        raise SystemExit("STOP: fixture has group membership")
    cur.execute("SELECT count(*) AS n FROM ca_identity.user_session WHERE user_id=%s::uuid", (row["id"],))
    if cur.fetchone()["n"] != 0:
        raise SystemExit("STOP: fixture has sessions")
    return row


def baseline(cur, uid, marker):
    cur.execute("""SELECT display_name, email, email_normalized, updated_at,
                 is_active, is_locked, failed_login_count, locked_at,
                 lock_reason, last_failed_login_at
                 FROM ca_identity.user_account WHERE user_id=%s::uuid""", (uid,))
    row = cur.fetchone()
    cur.execute("SELECT count(*) AS n FROM ca_identity.activity_event WHERE metadata=%s", (marker,))
    audit = cur.fetchone()["n"]
    cur.execute("SELECT count(*) AS n FROM ca_identity.user_session WHERE user_id=%s::uuid", (uid,))
    sessions = cur.fetchone()["n"]
    return row, audit, sessions


def preflight(conn):
    with conn.cursor() as c:
        c.execute("SET TRANSACTION READ ONLY")
        identity_guard(c)
        fixture = fixture_guard(c)
        required = [
            ("user profile UPDATE", "SELECT has_column_privilege(current_user,'ca_identity.user_account','email_normalized','UPDATE') AS ok"),
            ("user updated_at UPDATE", "SELECT has_column_privilege(current_user,'ca_identity.user_account','updated_at','UPDATE') AS ok"),
            ("audit INSERT", "SELECT has_table_privilege(current_user,'ca_identity.activity_event','INSERT') AS ok"),
            ("audit sequence USAGE", "SELECT has_sequence_privilege(current_user,'ca_identity.activity_event_activity_log_id_seq','USAGE') AS ok"),
        ]
        for label, sql in required:
            c.execute(sql)
            if c.fetchone()["ok"] is not True:
                raise SystemExit("STOP: missing permission: " + label)
        c.execute("""SELECT email_normalized FROM ca_identity.user_account
                     WHERE user_id<>%s::uuid AND email_normalized IS NOT NULL
                     ORDER BY email_normalized LIMIT 1""", (fixture["id"],))
        existing = c.fetchone()
        if not existing:
            raise SystemExit("STOP: no existing normalized email for collision test")
        c.execute("""SELECT count(*) AS n FROM pg_indexes WHERE schemaname='ca_identity'
                     AND tablename='user_account' AND indexname='ux_core_user_email_normalized_ci'
                     AND indexdef ILIKE '%%UNIQUE%%'""")
        if c.fetchone()["n"] != 1:
            raise SystemExit("STOP: expected unique email index absent")
        c.execute("""SELECT count(*) AS n FROM pg_constraint
                     WHERE conrelid='ca_identity.activity_event'::regclass
                     AND conname='ck_core_user_activity_metadata_json'""")
        if c.fetchone()["n"] != 1:
            raise SystemExit("STOP: required metadata JSON constraint absent")
        return fixture["id"], existing["email_normalized"]


def write_begin(conn, uid):
    with conn.cursor() as c:
        c.execute("SET TRANSACTION READ WRITE")
        identity_guard(c)
        c.execute("SELECT current_setting('transaction_read_only') AS readonly")
        if c.fetchone()["readonly"] != "off":
            raise SystemExit("STOP: read-write transaction unavailable")
        c.execute("""SELECT username, password_hash, is_active FROM ca_identity.user_account
                     WHERE user_id=%s::uuid FOR UPDATE""", (uid,))
        row = c.fetchone()
        if not row or row["username"] != TEST_USERNAME or row["password_hash"] is not None or row["is_active"] is not False:
            raise SystemExit("STOP: fixture changed while locking")


def confirm_clean(conn, uid, marker, expected):
    with conn.cursor() as c:
        c.execute("SET TRANSACTION READ ONLY")
        identity_guard(c)
        after = baseline(c, uid, marker)
        if after != expected:
            raise SystemExit("FAIL: post-rollback fingerprint differs from baseline")
    conn.rollback()


def run_tests(conn, uid, collision):
    from psycopg import errors
    marker = '{"c1f_test":"' + uuid.uuid4().hex + '"}'
    try:
        with conn.cursor() as c:
            c.execute("SET TRANSACTION READ ONLY")
            before = baseline(c, uid, marker)
            if before[1] != 0 or before[2] != 0:
                raise SystemExit("STOP: fixture audit/session not empty")
    finally:
        conn.rollback()

    # A: Case-insensitive collision: unique constraint must reject it.
    try:
        write_begin(conn, uid)
        with conn.cursor() as c:
            try:
                c.execute(f"""UPDATE ca_identity.user_account SET email_normalized=%s,
                           updated_at={NOW} WHERE user_id=%s::uuid""",
                          (collision.swapcase(), uid))
            except errors.UniqueViolation:
                print("PASS: duplicate email (case-insensitive) rejected by unique index")
            else:
                raise SystemExit("FAIL: duplicate email unexpectedly accepted")
    finally:
        conn.rollback()
    confirm_clean(conn, uid, marker, before)

    # B: Valid account UPDATE followed by *failed audit INSERT*.
    try:
        write_begin(conn, uid)
        with conn.cursor() as c:
            c.execute(f"""UPDATE ca_identity.user_account SET
                      email_normalized=%s, updated_at={NOW} WHERE user_id=%s::uuid""",
                      ("c1f-" + uuid.uuid4().hex + "@example.invalid", uid))
            try:
                c.execute("""INSERT INTO ca_identity.activity_event
                           (user_id, activity_type, module, action, metadata)
                           VALUES (%s::uuid,'MANAGEMENT','USER_MANAGEMENT',
                                   'C1F_FORCED_FAILURE',%s)""", (uid, "{invalid-json"))
            except errors.CheckViolation:
                print("PASS: invalid audit metadata rejected after temporary user UPDATE")
            else:
                raise SystemExit("FAIL: invalid audit metadata unexpectedly accepted")
    finally:
        conn.rollback()
    confirm_clean(conn, uid, marker, before)
    print("PASS: user unchanged after failed audit and ROLLBACK")

    # C: Separate concurrent transaction cannot overwrite a row held by first writer.
    second = connect()
    try:
        try:
            write_begin(conn, uid)
            with conn.cursor() as c:
                c.execute(f"""UPDATE ca_identity.user_account SET
                          email_normalized=%s, updated_at={NOW} WHERE user_id=%s::uuid""",
                          ("c1f-" + uuid.uuid4().hex + "@example.invalid", uid))
            with second.cursor() as c:
                c.execute("SET TRANSACTION READ WRITE")
                identity_guard(c)
                c.execute("SET LOCAL lock_timeout = '750ms'")
                try:
                    c.execute(f"""UPDATE ca_identity.user_account SET
                              email_normalized=%s, updated_at={NOW} WHERE user_id=%s::uuid""",
                              ("c1f-" + uuid.uuid4().hex + "@example.invalid", uid))
                except errors.LockNotAvailable:
                    print("PASS: concurrent update of same user blocked by row lock")
                else:
                    raise SystemExit("FAIL: conflicting concurrent UPDATE unexpectedly proceeded")
        finally:
            second.rollback()
            conn.rollback()
    finally:
        second.close()
    confirm_clean(conn, uid, marker, before)
    print("PASS: no persistent account/session/audit changes")
    print("RESULT: PASS (ALL TRANSACTIONS ROLLED BACK)")


def main():
    ap = argparse.ArgumentParser(description=__doc__)
    modes = ap.add_mutually_exclusive_group()
    modes.add_argument("--live", action="store_true")
    modes.add_argument("--rollback-test", action="store_true")
    ap.add_argument("--ack-rollback", action="store_true")
    args = ap.parse_args()
    print("PHASE 3G-C1-F — EMAIL INTEGRITY / AUDIT FAILURE / CONCURRENCY")
    if not (args.live or args.rollback_test):
        print("STATIC PASS: no DB connection; only standalone test script supplied")
        return
    config_guard()
    if args.rollback_test and not args.ack_rollback:
        raise SystemExit("STOP: --ack-rollback is required")
    conn = connect()
    try:
        uid, collision = preflight(conn)
        print("PREFLIGHT: local role, disposable account, grants and constraints READY")
        if args.live:
            print("LIVE RESULT: PASS (READ ONLY; NO WRITES)")
            return
        conn.rollback()
        run_tests(conn, uid, collision)
    finally:
        conn.rollback()
        conn.close()


if __name__ == "__main__":
    main()
