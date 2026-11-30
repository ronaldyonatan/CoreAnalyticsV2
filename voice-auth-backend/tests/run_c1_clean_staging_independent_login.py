"""Independent PostgreSQL LOGIN gate for C1 clean staging; no DB writes.

Run from voice-auth-backend: python -m tests.run_c1_clean_staging_independent_login
Requires a password for the existing coreanalytics_app role.
"""
from __future__ import annotations

import argparse
import getpass
import json
import os
import secrets
import sys
from contextlib import contextmanager
from uuid import uuid4

DB = "coreanalytics_c1_migration_test"
USER = "coreanalytics_app"
TABLES = (
    "user_account", "user_session", "user_group", "user_group_member",
    "group_menu_access", "menu", "activity_event",
)


def ensure(condition, reason):
    if not condition:
        raise AssertionError(reason)


@contextmanager
def temporary_env(changes):
    original = {k: os.environ.get(k) for k in changes}
    os.environ.update(changes)
    try:
        yield
    finally:
        for key, value in original.items():
            if value is None:
                os.environ.pop(key, None)
            else:
                os.environ[key] = value


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--port", type=int, default=5433)
    args = parser.parse_args()
    ensure(args.host in ("127.0.0.1", "localhost", "::1"), "HOST_NOT_LOOPBACK")
    ensure(1 <= args.port <= 65535, "INVALID_PORT")

    import psycopg
    password = getpass.getpass("Password PostgreSQL role coreanalytics_app (NOT postgres): ")
    ensure(bool(password), "EMPTY_ROLE_PASSWORD")
    conn_args = dict(host=args.host, port=args.port, dbname=DB, user=USER,
                     password=password, connect_timeout=5,
                     options="-c default_transaction_read_only=on -c statement_timeout=10000")
    print("STEP 1/4: independent non-superuser PostgreSQL LOGIN")
    with psycopg.connect(**conn_args) as conn:
        with conn.cursor() as cur:
            cur.execute("SELECT current_database(), current_user, session_user, current_setting('transaction_read_only')")
            database, current_user, session_user, read_only = cur.fetchone()
            ensure((database, current_user, session_user, read_only) == (DB, USER, USER, "on"),
                   "WRONG_DATABASE_ROLE_OR_READONLY")
            cur.execute("SELECT rolsuper, rolbypassrls, rolcanlogin FROM pg_roles WHERE rolname=current_user")
            superuser, bypass, can_login = cur.fetchone()
            ensure(not superuser and not bypass and can_login, "UNSAFE_RUNTIME_ROLE")
            cur.execute("SELECT has_schema_privilege(current_user, 'ca_identity', 'USAGE')")
            ensure(cur.fetchone()[0], "NO_SCHEMA_USAGE")
            # Check SQL privileges across the whole schema, not just the tables used by group management.
            cur.execute("""
                SELECT c.relname,
                       has_table_privilege(current_user, c.oid, 'INSERT'),
                       has_table_privilege(current_user, c.oid, 'UPDATE'),
                       has_table_privilege(current_user, c.oid, 'DELETE'),
                       has_table_privilege(current_user, c.oid, 'TRUNCATE')
                FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
                WHERE n.nspname='ca_identity' AND c.relkind IN ('r','p')
                ORDER BY c.relname
            """)
            acl = cur.fetchall()
            ensure(bool(acl), "SCHEMA_TABLES_MISSING")
            unexpected = [name for name, *privileges in acl if any(privileges)]
            ensure(not unexpected, "UNEXPECTED_WRITE_PRIVILEGES:" + ",".join(unexpected))
            for table in TABLES:
                cur.execute("SELECT has_table_privilege(current_user, %s, 'SELECT')", (f"ca_identity.{table}",))
                ensure(cur.fetchone()[0], f"MISSING_SELECT_{table}")
            cur.execute("""
                SELECT (SELECT count(*) FROM ca_identity.user_account),
                       (SELECT count(*) FROM ca_identity.user_group),
                       (SELECT count(*) FROM ca_identity.menu),
                       (SELECT count(*) FROM ca_identity.user_group_member),
                       (SELECT count(*) FROM ca_identity.group_menu_access),
                       (SELECT count(*) FROM ca_identity.user_session),
                       (SELECT count(*) FROM ca_identity.user_account WHERE is_active),
                       (SELECT count(*) FROM ca_identity.menu WHERE is_active),
                       (SELECT count(*) FROM ca_identity.group_menu_access WHERE can_create OR can_edit OR can_delete)
            """)
            counts = cur.fetchone()
            ensure(counts == (9, 4, 11, 4, 19, 0, 0, 0, 0),
                   f"BASELINE_MISMATCH:{counts}")
        conn.rollback()
    print("PASS: independent LOGIN + SQL READ privileges + baseline + no WRITE grants")

    print("STEP 2/4: candidate uses a separate connection as real role")
    changes = {
        "CORE_C1_GROUP_CANDIDATE": "YES_LOCAL_TEST_ONLY",
        "CORE_C1_GROUP_PG_HOST": args.host,
        "CORE_C1_GROUP_PG_PORT": str(args.port),
        "CORE_C1_GROUP_PG_DATABASE": DB,
        "CORE_C1_GROUP_PG_USER": USER,
        "CORE_C1_GROUP_PG_PASSWORD": password,
    }
    with temporary_env(changes):
        from app.services.management_pg_group_candidate import _candidate_enabled, _connection
        from app.services.management_pg_group_read_candidate import _read_conn, can_read_group_management
        from app.services.management_pg_group_test_session_verifier import verify_pg_test_session
        ensure(_candidate_enabled(), "CANDIDATE_GUARD_DISABLED")
        with _connection() as conn:
            row = conn.execute("SELECT current_database() AS db, current_user AS role").fetchone()
            ensure(row["db"] == DB and row["role"] == USER, "CANDIDATE_CONNECTION_MISMATCH")
        print("PASS: candidate independent DB connection")

        print("STEP 3/4: read-only adapter and negative session tests")
        with _read_conn() as conn:
            row = conn.execute("SELECT current_database() AS db, current_user AS role").fetchone()
            ensure(row["db"] == DB and row["role"] == USER, "READ_CONNECTION_MISMATCH")
        random_token = "pg." + secrets.token_urlsafe(36)
        ensure(verify_pg_test_session(random_token) is None, "UNKNOWN_SESSION_ACCEPTED")
        ensure(verify_pg_test_session("pg.invalid") is None, "INVALID_SESSION_ACCEPTED")
        ensure(not can_read_group_management(str(uuid4()), str(uuid4())), "UNKNOWN_ACTOR_ALLOWED")
        print("PASS: real READ adapter; unknown session and actor denied")

    print("STEP 4/4: conclude without DML or role changes")
    print(json.dumps({
        "status": "PASS_C1_CLEAN_STAGING_INDEPENDENT_LOGIN_READ_ONLY",
        "database": DB,
        "role": USER,
        "independent_pg_login": True,
        "candidate_connection": True,
        "read_adapter_connection": True,
        "negative_session_checks": True,
        "write_privileges": False,
        "import_baseline_unchanged": True,
        "real_http_login_tested": False,
        "five_native_write_operations_tested_in_this_run": False,
        "db_writes": False,
        "production_modified": False,
        "cutover_allowed": False,
        "python": {"executable": sys.executable, "prefix": sys.prefix,
                   "base_prefix": sys.base_prefix, "venv_active": sys.prefix != sys.base_prefix},
    }, indent=2))


if __name__ == "__main__":
    try:
        main()
    except Exception as exc:
        print(json.dumps({"status": "FAIL_C1_INDEPENDENT_LOGIN_GATE",
                          "error_type": type(exc).__name__,
                          "message": str(exc), "db_writes": False,
                          "cutover_allowed": False}, indent=2), file=sys.stderr)
        raise SystemExit(1)
