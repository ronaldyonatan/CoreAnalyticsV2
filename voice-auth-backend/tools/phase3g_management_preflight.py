#!/usr/bin/env python3
"""Phase 3G: static management route inventory + local PG read-only structural preflight.
Does not import server, alter the DB, or access API endpoints.
"""
import ast
import getpass
import os
from pathlib import Path

BASE = Path(__file__).resolve().parents[1]
TARGET_NAMES = {"management_api.py", "management.py", "identity_pg_repository.py"}
TABLES = ("user_account", "user_group", "group_member", "group_menu", "menu", "user_group_member", "user_group_menu")

def find_source(name):
    found = [p for p in BASE.rglob(name) if ".venv" not in p.parts and "node_modules" not in p.parts]
    return sorted(found, key=lambda p: (len(p.parts), str(p)))[:3]

def route_audit():
    print("\n[STATIC] Management routes (no Flask imports)")
    files = find_source("management_api.py") or find_source("management.py")
    if not files:
        print("REVIEW: management_api.py not found; inspect backend route registration manually")
        return False
    for p in files:
        print("SOURCE:", p.relative_to(BASE))
        try:
            tree = ast.parse(p.read_text(encoding="utf-8"))
        except (SyntaxError, UnicodeError) as exc:
            print("REVIEW: unable to parse:", type(exc).__name__)
            continue
        count = 0
        for node in ast.walk(tree):
            if not isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)):
                continue
            for dec in node.decorator_list:
                if not isinstance(dec, ast.Call) or not isinstance(dec.func, ast.Attribute):
                    continue
                if dec.func.attr not in ("route", "get", "post", "put", "delete", "patch"):
                    continue
                if not dec.args or not isinstance(dec.args[0], ast.Constant) or not isinstance(dec.args[0].value, str):
                    continue
                methods = [dec.func.attr.upper()] if dec.func.attr != "route" else []
                for kw in dec.keywords:
                    if kw.arg == "methods" and isinstance(kw.value, (ast.List, ast.Tuple)):
                        methods = [v.value for v in kw.value.elts if isinstance(v, ast.Constant) and isinstance(v.value, str)]
                print(f"  {','.join(methods) or 'DEFAULT'} {dec.args[0].value} -> {node.name}")
                count += 1
        print("INFO: routes found:", count)
    return True

def db_audit():
    print("\n[POSTGRESQL] Read-only structural inventory")
    try:
        import psycopg
    except ImportError:
        print("STOP: psycopg unavailable in this Python environment")
        return False
    host = os.getenv("CORE_IDENTITY_PG_HOST", "127.0.0.1")
    port = int(os.getenv("CORE_IDENTITY_PG_PORT", "5433"))
    database = os.getenv("CORE_IDENTITY_PG_DATABASE", "coreanalytics")
    user = os.getenv("CORE_IDENTITY_PG_USER", "coreanalytics_app")
    if host not in ("localhost", "127.0.0.1", "::1") or port != 5433 or database != "coreanalytics" or user != "coreanalytics_app":
        print("STOP: expected only local PG 127.0.0.1:5433/coreanalytics as coreanalytics_app")
        return False
    password = os.getenv("CORE_IDENTITY_PG_PASSWORD") or getpass.getpass("PostgreSQL coreanalytics_app password (hidden): ")
    try:
        with psycopg.connect(host=host, port=port, dbname=database, user=user, password=password,
                             options="-c default_transaction_read_only=on", connect_timeout=8) as conn:
            with conn.cursor() as cur:
                cur.execute("SELECT current_user, current_database(), current_setting('transaction_read_only')")
                role, db, readonly = cur.fetchone()
                if (role, db, readonly) != ("coreanalytics_app", "coreanalytics", "on"):
                    print("STOP: unexpected role, db, or read-only transaction")
                    return False
                print("PASS: database=coreanalytics; role=coreanalytics_app; read_only=on")
                cur.execute("""
                    SELECT table_name
                    FROM information_schema.tables
                    WHERE table_schema='ca_identity' AND table_type='BASE TABLE'
                    ORDER BY table_name
                """)
                tables = [r[0] for r in cur.fetchall()]
                print("TABLES:", ", ".join(tables) or "NONE")
                if not tables:
                    print("STOP: no ca_identity tables visible")
                    return False
                cur.execute("""
                    SELECT table_name, column_name, data_type, is_nullable
                    FROM information_schema.columns
                    WHERE table_schema='ca_identity'
                    ORDER BY table_name, ordinal_position
                """)
                cols = cur.fetchall()
                print("\n[COLUMNS] Names/types/nullability only; no row values")
                for t in tables:
                    if t not in ("user_account", "user_group", "user_group_member", "group_member", "group_menu", "user_group_menu", "menu", "menu_item", "user_group_access"):
                        continue
                    print(t + ":")
                    for table, column, dtype, nullable in cols:
                        if table == t:
                            print("  ", column, dtype, "NULL" if nullable == "YES" else "NOT NULL")
                print("\n[PERMISSIONS] Per-table role grants (no writes)")
                for t in tables:
                    if t not in ("user_account", "user_group", "user_group_member", "group_member", "group_menu", "user_group_menu", "menu", "menu_item", "user_group_access"):
                        continue
                    cur.execute("SELECT has_table_privilege(%s, %s, 'SELECT'), has_table_privilege(%s, %s, 'INSERT'), has_table_privilege(%s, %s, 'UPDATE'), has_table_privilege(%s, %s, 'DELETE')",
                                (user, f"ca_identity.{t}", user, f"ca_identity.{t}", user, f"ca_identity.{t}", user, f"ca_identity.{t}"))
                    select, insert, update, delete = cur.fetchone()
                    print(f"  {t}: SELECT={select} INSERT={insert} UPDATE={update} DELETE={delete}")
                cur.execute("""
                    SELECT tc.table_name, kcu.column_name, ccu.table_name, ccu.column_name
                    FROM information_schema.table_constraints tc
                    JOIN information_schema.key_column_usage kcu
                      ON tc.constraint_name=kcu.constraint_name AND tc.table_schema=kcu.table_schema
                    JOIN information_schema.constraint_column_usage ccu
                      ON ccu.constraint_name=tc.constraint_name AND ccu.table_schema=tc.table_schema
                    WHERE tc.table_schema='ca_identity' AND tc.constraint_type='FOREIGN KEY'
                    ORDER BY tc.table_name, kcu.column_name
                """)
                fk = cur.fetchall()
                print("\n[FOREIGN KEYS]")
                for child, cc, parent, pc in fk:
                    if child in tables and ("group" in child or "menu" in child or child == "user_account"):
                        print(f"  {child}.{cc} -> {parent}.{pc}")
    except Exception as exc:
        print("STOP: PostgreSQL audit failed:", type(exc).__name__)
        return False
    print("\nRESULT: PASS (Phase 3G read-only discovery; CRUD NOT tested)")
    return True

if __name__ == "__main__":
    print("Phase 3G — User/Group Management PostgreSQL preflight")
    print("No API writes, no mutations, no secrets or user records printed")
    route_audit()
    raise SystemExit(0 if db_audit() else 1)
