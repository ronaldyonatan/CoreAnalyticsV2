#!/usr/bin/env python3
"""Phase 3G-C: non-mutating inventory for native Management CRUD migration.

Run: PYTHONPATH=. python tools/phase3gc_crud_preflight.py
     PYTHONPATH=. python tools/phase3gc_crud_preflight.py --live
Never prints user records or credentials and never executes a write query.
"""
from __future__ import annotations

import argparse
import ast
import os
from pathlib import Path

BASE = Path(__file__).resolve().parents[1]
ROUTE_SOURCE = BASE / 'app/routes/management_api.py'
TABLES = (
    'user_account', 'user_group', 'user_group_member', 'group_menu_access',
    'menu', 'user_session', 'activity_event',
)
EXPECTED_WRITERS = {
    'update_user_profile': 'update_user_profile',
    'set_user_status': 'set_user_active',
    'unlock_user': 'unlock_user',
    'save_user_groups': 'save_user_groups',
    'register_user': 'register_user',
    'enroll_voice': None,
    'create_group': 'create_group',
    'update_group': 'update_group',
    'set_group_status': 'set_group_active',
    'save_group_menus': 'save_group_menus',
}
EXPECTED_READS = {
    'list_users', 'get_user_groups', 'get_user_access',
    'list_groups', 'get_group', 'get_group_menus',
}


def check_static() -> bool:
    print('PHASE 3G-C CRUD PREFLIGHT — STATIC (no application imports)')
    source = ROUTE_SOURCE.read_text(encoding='utf-8')
    tree = ast.parse(source, filename=str(ROUTE_SOURCE))
    functions = {n.name: n for n in tree.body if isinstance(n, (ast.FunctionDef, ast.AsyncFunctionDef))}
    problems = []
    for name, client_call in EXPECTED_WRITERS.items():
        fn = functions.get(name)
        if fn is None:
            problems.append('Missing route function: ' + name)
            continue
        methods = []
        for dec in fn.decorator_list:
            if not isinstance(dec, ast.Call):
                continue
            for kw in dec.keywords:
                if kw.arg == 'methods' and isinstance(kw.value, (ast.List, ast.Tuple)):
                    methods += [e.value for e in kw.value.elts if isinstance(e, ast.Constant)]
        calls = sorted({n.func.attr for n in ast.walk(fn)
                        if isinstance(n, ast.Call) and isinstance(n.func, ast.Attribute)})
        safe_route = set(methods).issubset({'POST', 'PUT', 'PATCH', 'DELETE'}) and bool(methods)
        marker = 'PASS' if safe_route and (client_call is None or client_call in calls) else 'CHECK'
        print(f'{marker}: {name} method={",".join(methods) or "UNRESOLVED"} '
              f'legacy_call={client_call or "SPECIAL_VOICE_FLOW"}')
        if marker == 'CHECK':
            problems.append('Unexpected writer contract: ' + name)
    guard = functions.get('_guard_pg_management')
    guard_source = ast.get_source_segment(source, guard) if guard else ''
    guard_ok = (bool(guard) and 'PG_MANAGEMENT_WRITE_DISABLED' in (guard_source or '')
                and "request.method != 'GET'" in (guard_source or ''))
    print(('PASS' if guard_ok else 'FAIL') + ': PG preview still blocks all mutations')
    if not guard_ok:
        problems.append('Mutation gate not found')
    missing_reads = EXPECTED_READS - set(functions)
    print(('PASS' if not missing_reads else 'FAIL') + ': six read endpoints present')
    if missing_reads:
        problems.append('Missing reads')
    if problems:
        for item in problems:
            print('ISSUE:', item)
    print('STATIC RESULT:', 'PASS' if not problems else 'REVIEW_REQUIRED')
    return not problems


def check_live() -> bool:
    print('\nPHASE 3G-C CRUD PREFLIGHT — LIVE (PostgreSQL read-only)')
    expected = {
        'CORE_IDENTITY_PG_HOST': {'127.0.0.1', 'localhost', '::1'},
        'CORE_IDENTITY_PG_DATABASE': {'coreanalytics'},
        'CORE_IDENTITY_PG_USER': {'coreanalytics_app'},
    }
    for key, allowed in expected.items():
        if os.getenv(key) not in allowed:
            print('STOP: local-only configuration missing or unexpected:', key)
            return False
    if not os.getenv('CORE_IDENTITY_PG_PASSWORD'):
        print('STOP: PostgreSQL app password not configured')
        return False
    import psycopg
    from psycopg.rows import dict_row
    try:
        with psycopg.connect(
            host=os.environ['CORE_IDENTITY_PG_HOST'],
            port=int(os.getenv('CORE_IDENTITY_PG_PORT', '5433')),
            dbname=os.environ['CORE_IDENTITY_PG_DATABASE'],
            user=os.environ['CORE_IDENTITY_PG_USER'],
            password=os.environ['CORE_IDENTITY_PG_PASSWORD'],
            options='-c default_transaction_read_only=on',
            row_factory=dict_row, connect_timeout=5,
        ) as conn:
            mode = conn.execute('SHOW transaction_read_only').fetchone()['transaction_read_only']
            if mode != 'on':
                print('FAIL: connection is not read-only')
                return False
            print('PASS: transaction_read_only=on; role=coreanalytics_app')
            cols = conn.execute('''
                SELECT table_name, column_name, data_type, is_nullable,
                       column_default IS NOT NULL AS has_default
                FROM information_schema.columns
                WHERE table_schema='ca_identity' AND table_name=ANY(%s)
                ORDER BY table_name, ordinal_position
            ''', (list(TABLES),)).fetchall()
            for table in TABLES:
                rows = [r for r in cols if r['table_name'] == table]
                if not rows:
                    print('CHECK: missing table or no metadata visibility:', table)
                else:
                    print(f'TABLE {table} ({len(rows)} columns):')
                    for r in rows:
                        print(f"  {r['column_name']}: {r['data_type']} "
                              f"{'NULL' if r['is_nullable']=='YES' else 'NOT NULL'} "
                              f"default={'yes' if r['has_default'] else 'no'}")
            grants = conn.execute('''
                SELECT table_name, privilege_type
                FROM information_schema.role_table_grants
                WHERE table_schema='ca_identity' AND grantee=current_user
                  AND table_name=ANY(%s)
                ORDER BY table_name, privilege_type
            ''', (list(TABLES),)).fetchall()
            print('\nROLE GRANTS (metadata only):')
            for table in TABLES:
                perms = sorted({r['privilege_type'] for r in grants if r['table_name']==table})
                print(f'  {table}: {",".join(perms) if perms else "not listed"}')
            constraints = conn.execute('''
                SELECT tc.table_name, tc.constraint_type, tc.constraint_name
                FROM information_schema.table_constraints tc
                WHERE tc.table_schema='ca_identity' AND tc.table_name=ANY(%s)
                ORDER BY tc.table_name, tc.constraint_type, tc.constraint_name
            ''', (list(TABLES),)).fetchall()
            print('\nCONSTRAINT INVENTORY (names/types only):')
            for r in constraints:
                print(f"  {r['table_name']}: {r['constraint_type']} {r['constraint_name']}")
            print('LIVE RESULT: PASS (inventory only; no CRUD executed or approved)')
            return True
    except Exception as exc:
        print('LIVE RESULT: FAIL')
        print('ERROR_TYPE:', type(exc).__name__)
        print('SQLSTATE:', getattr(exc, 'sqlstate', None))
        return False


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--live', action='store_true', help='inspect local PG metadata without writes')
    args = parser.parse_args()
    ok = check_static()
    if args.live and ok:
        ok = check_live()
    raise SystemExit(0 if ok else 1)


if __name__ == '__main__':
    main()
