"""Set Ronald's *native testing* password only in isolated C1 Clean Staging.

Run from voice-auth-backend:
  python -m tests.run_c1_ronald_password_stage

No BEAM/production changes; fail closed on any unexpected schema/data state.
"""
from __future__ import annotations

import getpass
import json
from pathlib import Path

import psycopg

DB = "coreanalytics_c1_migration_test"
HOST = "127.0.0.1"
PORT = 5433
CONFIRM = "SET RONALD C1 TEST PASSWORD"


def stop(reason: str) -> None:
    raise SystemExit(f"STOP: {reason}")


def main() -> None:
    # Import the app's canonical hashing methods, not a new hashing policy.
    from app.services.password_service import hash_password, verify_password

    admin_password = getpass.getpass("PostgreSQL CLEAN STAGING admin password: ")
    if not admin_password:
        stop("missing PostgreSQL password")
    with psycopg.connect(
        host=HOST, port=PORT, dbname=DB, user="postgres",
        password=admin_password, connect_timeout=5,
        options="-c statement_timeout=10000 -c lock_timeout=3000",
    ) as conn:
        with conn.cursor() as cur:
            cur.execute("SELECT current_database(), current_user")
            if cur.fetchone() != (DB, "postgres"):
                stop("database/role mismatch")
            if conn.info.host != HOST or conn.info.port != PORT:
                stop("unexpected PostgreSQL endpoint")
            cur.execute("""
                SELECT user_id, username, is_active, is_locked, password_hash
                FROM ca_identity.user_account
                WHERE lower(username)='ronald'
                FOR UPDATE
            """)
            users = cur.fetchall()
            if len(users) != 1 or users[0][1] != "ronald":
                stop("expected exactly one literal username ronald")
            uid, _username, active, locked, old_hash = users[0]
            if not active or locked:
                stop("ronald must be active and unlocked")
            if old_hash is not None:
                stop("ronald already has a password hash; refusing overwrite")
            cur.execute("""
                SELECT g.group_code, g.is_active
                FROM ca_identity.user_group_member gm
                JOIN ca_identity.user_group g ON gm.group_id=g.group_id
                WHERE gm.user_id=%s
            """, (uid,))
            groups = cur.fetchall()
            if groups != [("ADMIN", True)]:
                stop("ronald ADMIN membership is not as expected")
            cur.execute("SELECT count(*),count(*) FILTER (WHERE is_active) FROM ca_identity.menu")
            if cur.fetchone() != (11, 11):
                stop("expected exactly 11 active menus")
            cur.execute("""
                SELECT count(*) FROM ca_identity.group_menu_access a
                JOIN ca_identity.user_group g ON g.group_id=a.group_id
                JOIN ca_identity.menu m ON m.menu_id=a.menu_id
                WHERE g.group_code='ADMIN' AND g.is_active AND m.is_active AND a.can_view
            """)
            if cur.fetchone()[0] != 11:
                stop("ADMIN does not have 11 view grants")
            cur.execute("""
                SELECT count(*) FROM ca_identity.user_account
                WHERE username <> 'ronald' AND is_active
            """)
            if cur.fetchone()[0] != 0:
                stop("some other imported user is active")

            print(json.dumps({
                "status": "PASS_RONALD_PASSWORD_PREFLIGHT",
                "database": DB,
                "ronald_active": True,
                "admin_membership": True,
                "admin_view_menus": 11,
                "other_active_users": 0,
                "existing_password_hash": False,
                "production_modified": False,
            }, indent=2))

            new_password = getpass.getpass("New native C1 TEST password for ronald: ")
            repeat = getpass.getpass("Repeat native C1 TEST password: ")
            if not new_password or new_password != repeat:
                stop("passwords empty or do not match")
            if len(new_password) < 12:
                stop("use at least 12 characters for the test password")
            password_hash = hash_password(new_password)
            if not password_hash.startswith("$argon2id$") or not verify_password(new_password, password_hash):
                stop("Argon2 self-check failed")
            del new_password, repeat
            print("PASS: password hashed and verified using application password service")
            if input(f"Type exactly '{CONFIRM}' to COMMIT only this password hash: ").strip() != CONFIRM:
                stop("confirmation not given; transaction will roll back")
            cur.execute("""
                UPDATE ca_identity.user_account
                SET password_hash=%s, updated_at=(clock_timestamp() AT TIME ZONE 'Asia/Jakarta')
                WHERE user_id=%s AND username='ronald' AND is_active
                  AND NOT is_locked AND password_hash IS NULL
                RETURNING user_id
            """, (password_hash, uid))
            if len(cur.fetchall()) != 1:
                stop("password update CAS failed")
            conn.commit()

    # Verify in independent read-only transaction, without printing the hash.
    with psycopg.connect(host=HOST, port=PORT, dbname=DB, user="postgres",
                         password=admin_password, connect_timeout=5) as conn:
        with conn.cursor() as cur:
            cur.execute("BEGIN READ ONLY")
            cur.execute("""
                SELECT is_active,is_locked,(password_hash LIKE '$argon2id$%%')
                FROM ca_identity.user_account WHERE username='ronald'
            """)
            assert cur.fetchone() == (True, False, True)
            cur.execute("SELECT count(*) FROM ca_identity.user_account WHERE username <> 'ronald' AND is_active")
            assert cur.fetchone()[0] == 0
            conn.rollback()
    print(json.dumps({
        "status": "PASS_C1_RONALD_NATIVE_PASSWORD_STAGED",
        "database": DB,
        "argon2_hash_saved": True,
        "other_users_activated": 0,
        "real_http_login_tested": False,
        "production_modified": False,
        "beam_modified": False,
        "cutover_allowed": False,
    }, indent=2))


if __name__ == "__main__":
    main()
