#!/usr/bin/env python3
"""Read-only schema and permissions preflight for local Identity repository migration.

Reports structure/counts ONLY, never credentials, tokens, hashes or PII.
Run from voice-auth-backend with PYTHONPATH=. .
"""
from __future__ import annotations
import getpass
import os
import sys
from pathlib import Path

BASE = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(BASE))

from app.services.identity_pg_connection import identity_connect

EXPECTED = {
    "user_account": 9, "user_group": 4, "menu": 11,
    "user_group_member": 4, "group_menu_access": 19,
    "user_session": 93, "password_reset_token": 7,
    "voice_profile": 7, "voice_sample": 20,
    "login_event": 392, "activity_event": 0, "voice_auth_event": 257,
}


def main() -> int:
    os.environ.setdefault("CORE_IDENTITY_PG_USER", "coreanalytics_app")
    if not os.environ.get("CORE_IDENTITY_PG_PASSWORD"):
        os.environ["CORE_IDENTITY_PG_PASSWORD"] = getpass.getpass("PostgreSQL coreanalytics_app password: ")
    with identity_connect() as conn:
        with conn.cursor() as cur:
            cur.execute("SELECT current_database(), current_user, current_setting('transaction_read_only')")
            database, role, readonly = cur.fetchone()
            if database != "coreanalytics" or role != "coreanalytics_app" or readonly != "on":
                raise RuntimeError("Unexpected DB/role/read-only state: abort")
            print(f"Database: {database} | Role: {role} | Read-only: {readonly}")
            cur.execute("""
                SELECT table_name, column_name, data_type, udt_name, is_nullable,
                       COALESCE(column_default, '')
                FROM information_schema.columns
                WHERE table_schema = 'ca_identity'
                ORDER BY table_name, ordinal_position
            """)
            cols = {}
            for table, name, dtype, udt, nullable, default in cur.fetchall():
                cols.setdefault(table, []).append((name, dtype, udt, nullable, default))
            mismatches = []
            print("\n--- TABLE COUNTS / APPLICATION PERMISSIONS ---")
            # Names are trusted literals, not input-derived SQL identifiers.
            for table, expected in EXPECTED.items():
                if table not in cols:
                    print(f"{table:24} MISSING")
                    mismatches.append(table)
                    continue
                cur.execute(f'SELECT COUNT(*) FROM ca_identity."{table}"')
                count = cur.fetchone()[0]
                cur.execute("""
                    SELECT has_table_privilege(current_user, %s, 'SELECT'),
                           has_table_privilege(current_user, %s, 'INSERT'),
                           has_table_privilege(current_user, %s, 'UPDATE'),
                           has_table_privilege(current_user, %s, 'DELETE')
                """, (f"ca_identity.{table}",)*4)
                perm = cur.fetchone()
                print(f"{table:24} {count:5} / {expected:<5}  S/I/U/D={''.join('Y' if x else '-' for x in perm)}")
                if count != expected:
                    mismatches.append(table)
            print("\n--- COLUMN STRUCTURE (NO ROW VALUES) ---")
            for table in EXPECTED:
                for name, dtype, udt, nullable, default in cols.get(table, []):
                    # Exclude defaults: a future default expression could carry literal secrets.
                    print(f"{table}.{name}: {dtype} ({udt}), nullable={nullable}")
            cur.execute("""
                SELECT conname, convalidated FROM pg_constraint
                WHERE connamespace = 'ca_identity'::regnamespace AND contype = 'f'
                ORDER BY conname
            """)
            fk = cur.fetchall()
            print("\nForeign keys:", len(fk), "| All validated:", all(v for _, v in fk))
            if len(fk) != 14 or not all(v for _, v in fk):
                mismatches.append("foreign_keys")
            for table, idcol in (("login_event", "login_log_id"), ("activity_event", "activity_log_id")):
                cur.execute("SELECT pg_get_serial_sequence(%s, %s)", (f"ca_identity.{table}", idcol))
                print(f"Sequence {table}: {'PRESENT' if cur.fetchone()[0] else 'MISSING'}")
    print("\nRESULT:", "PASS (schema inventory; runtime not switched)" if not mismatches else "REVIEW: " + ", ".join(mismatches))
    return 0 if not mismatches else 2


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    except Exception as exc:
        # Do not print DSN or exception messages that could contain sensitive connection details.
        print("PREFLIGHT FAILED:", type(exc).__name__, "(check local database connection and credentials)", file=sys.stderr)
        raise SystemExit(1)
