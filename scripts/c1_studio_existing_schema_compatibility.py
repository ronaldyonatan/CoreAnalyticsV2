#!/usr/bin/env python3
"""Read-only MAIN ca_studio inspection: compare existing schema to migration 036.

Does not modify databases, source, settings, or application processes. The result
contains names/structure/counts/privileges only, never data rows or credentials.
"""
from __future__ import annotations

import datetime as dt
import getpass
import json
import os
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
SQL_PATH = ROOT / 'voice-auth-backend/migrations/036_c1_studio_native_foundation.sql'
OUT = Path.home() / 'CoreAnalyticsV2-private-backups/c1-studio-existing-schema'
MAIN = 'coreanalytics'
SCHEMA = 'ca_studio'
ROLE = 'coreanalytics_app'
E6_HINTS = {
    'e6c_snapshot', 'e6d_owner_candidate', 'e6d_share_candidate',
    'e6d_admin_group_candidate', 'e6d_promotion_batch',
    'e6e_connection_candidate', 'e6e4_connection_secret_test',
    'e6e4b_connection_test', 'e6e4b_audit_test',
}


def fail(code: str) -> None:
    print(f'STOP_C1_STUDIO_SCHEMA_AUDIT: {code}', flush=True)
    raise SystemExit(2)


def split_top_level(text: str) -> list[str]:
    pieces = []
    level = 0
    start = 0
    quote = None
    for idx, ch in enumerate(text):
        if quote:
            if ch == quote:
                quote = None
            continue
        if ch in "'\"":
            quote = ch
        elif ch == '(':
            level += 1
        elif ch == ')':
            level -= 1
        elif ch == ',' and level == 0:
            pieces.append(text[start:idx].strip())
            start = idx + 1
    pieces.append(text[start:].strip())
    return pieces


def expected_schema(sql: str) -> dict[str, dict[str, str]]:
    # The supplied 036 DDL uses plain identifiers and one top-level CREATE TABLE per table.
    pat = re.compile(r'(?im)^CREATE TABLE ca_studio\.(\w+)\s*\(')
    tables = {}
    for m in pat.finditer(sql):
        nesting, quote, end = 1, None, m.end()
        while end < len(sql) and nesting:
            c = sql[end]
            if quote:
                if c == quote:
                    quote = None
            elif c in "'\"":
                quote = c
            elif c == '(':
                nesting += 1
            elif c == ')':
                nesting -= 1
            end += 1
        if nesting:
            fail('MALFORMED_036_SQL')
        fields = {}
        for entry in split_top_level(sql[m.end():end-1]):
            clean = entry.strip()
            match = re.match(r'(?s)^([a-z]\w*)\s+(uuid|varchar\s*\(\s*\d+\s*\)|char\s*\(\s*\d+\s*\)|text|integer|bigint|smallint|boolean|timestamptz|jsonb|bytea)(?=\s|$)', clean, flags=re.I)
            if match:
                fields[match.group(1)] = match.group(2).lower().replace(' ', '')
        tables[m.group(1)] = fields
    if len(tables) != 13 or not tables.get('object_owner'):
        fail(f'UNEXPECTED_036_SQL_SHAPE_{len(tables)}')
    return tables


def normalized_type(value: str) -> str:
    v = value.lower().replace(' ', '').replace('timestampwithtimezone', 'timestamptz')
    v = v.replace('charactervarying', 'varchar').replace('character(', 'char(')
    return v


def query(conn, sql: str, args=()):
    with conn.cursor() as cur:
        cur.execute(sql, args)
        return cur.fetchall()


def main():
    if not SQL_PATH.is_file():
        fail('MISSING_MIGRATION_036_SQL')
    expected = expected_schema(SQL_PATH.read_text(encoding='utf-8'))
    try:
        import psycopg
    except ImportError:
        fail('PSYCOPG_MISSING_USE_LOCAL_FULL_VENV')
    passwd = getpass.getpass('Password PostgreSQL postgres (read-only, MAIN localhost:5433): ')
    if not passwd:
        fail('EMPTY_PASSWORD')
    try:
        conn = psycopg.connect(host='127.0.0.1', port=5433, dbname=MAIN,
                               user='postgres', password=passwd, connect_timeout=8,
                               options='-c default_transaction_read_only=on -c statement_timeout=10000')
    except Exception as exc:
        print('Connection error type:', type(exc).__name__)
        fail('POSTGRES_MAIN_CONNECTION_FAILED')

    with conn:
        db, role, read_only = query(conn, 'SELECT current_database(), current_user, current_setting(\'transaction_read_only\')')[0]
        if db != MAIN or role != 'postgres' or read_only != 'on':
            fail('INVALID_DATABASE_ROLE_OR_READ_ONLY_MODE')
        schema_row = query(conn, '''SELECT n.nspname, pg_get_userbyid(n.nspowner),
                                         has_schema_privilege(%s,n.oid,'USAGE'),
                                         has_schema_privilege(%s,n.oid,'CREATE')
                                  FROM pg_namespace n WHERE n.nspname=%s''', (ROLE, ROLE, SCHEMA))
        schema_info = None
        existing = {}
        if schema_row:
            n, owner, app_usage, app_create = schema_row[0]
            schema_info = {'name': n, 'owner': owner, 'app_usage': bool(app_usage), 'app_create': bool(app_create)}
            rels = query(conn, '''SELECT c.relname,c.relkind,
                                         pg_get_userbyid(c.relowner),
                                         c.reltuples::float8
                                  FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
                                  WHERE n.nspname=%s AND c.relkind IN ('r','p','v','m','f')
                                  ORDER BY c.relname''', (SCHEMA,))
            for name, kind, owner, approximate_rows in rels:
                info = {'kind': kind, 'owner': owner, 'estimated_rows': int(approximate_rows) if approximate_rows >= 0 else None}
                if kind in ('r','p'):
                    cols = query(conn, '''SELECT a.attname,format_type(a.atttypid,a.atttypmod),a.attnotnull
                                     FROM pg_attribute a JOIN pg_class c ON c.oid=a.attrelid
                                     JOIN pg_namespace n ON n.oid=c.relnamespace
                                     WHERE n.nspname=%s AND c.relname=%s
                                       AND a.attnum>0 AND NOT a.attisdropped
                                     ORDER BY a.attnum''', (SCHEMA, name))
                    info['columns'] = {c: {'type': t, 'not_null': bool(nn)} for c,t,nn in cols}
                    constraints = query(conn, '''SELECT con.contype, pg_get_constraintdef(con.oid,true)
                                FROM pg_constraint con JOIN pg_class c ON c.oid=con.conrelid
                                JOIN pg_namespace n ON n.oid=c.relnamespace
                                WHERE n.nspname=%s AND c.relname=%s ORDER BY con.contype''', (SCHEMA, name))
                    # Only PK/FK/UNIQUE check definitions; avoid exposing check expressions potentially containing literals.
                    info['key_constraints'] = [ {'type': ct, 'definition': d}
                                            for ct,d in constraints if ct in ('p','f','u') ]
                    grants = query(conn, '''SELECT has_table_privilege(%s,c.oid,'SELECT'),
                                      has_table_privilege(%s,c.oid,'INSERT'),
                                      has_table_privilege(%s,c.oid,'UPDATE'),
                                      has_table_privilege(%s,c.oid,'DELETE')
                                  FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
                                  WHERE n.nspname=%s AND c.relname=%s''',
                                   (ROLE,ROLE,ROLE,ROLE,SCHEMA,name))[0]
                    info['app_privileges'] = dict(zip(('select','insert','update','delete'),map(bool, grants)))
                    # Non-destructive existence probe, not COUNT(*): fast even on large tables.
                    safe_name = psycopg.sql.Identifier(SCHEMA, name)
                    info['has_rows'] = bool(query(conn, psycopg.sql.SQL(
                        'SELECT EXISTS (SELECT 1 FROM {} LIMIT 1)').format(safe_name))[0][0])
                existing[name] = info
        fns = query(conn, '''SELECT p.proname,p.prokind
                            FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
                            WHERE n.nspname=%s ORDER BY p.proname''',(SCHEMA,)) if schema_row else []
        shared_tables = sorted(set(existing).intersection(expected))
        table_comparison = {}
        for name in shared_tables:
            real = existing[name]
            actual_columns = real.get('columns',{})
            want = expected[name]
            mismatch = []
            for col,wtype in want.items():
                if col in actual_columns and normalized_type(actual_columns[col]['type']) != normalized_type(wtype):
                    mismatch.append({'column':col, 'expected_type':wtype,'actual_type':actual_columns[col]['type']})
            table_comparison[name] = {
                'expected_columns': len(want),
                'missing_expected_columns': sorted(set(want)-set(actual_columns)),
                'extra_existing_columns': sorted(set(actual_columns)-set(want)),
                'different_types': mismatch,
                'existing_kind': real['kind'],
                'has_primary_key': any(c['type']=='p' for c in real.get('key_constraints',[])),
            }

        missing_foundation = sorted(set(expected)-set(existing))
        extra_existing = sorted(set(existing)-set(expected))
        candidates = sorted(set(existing) & E6_HINTS)
        incompatible = sorted(k for k,v in table_comparison.items() if
                              v['missing_expected_columns'] or v['different_types'] or v['existing_kind'] not in ('r','p'))
        if not schema_row:
            status = 'SCHEMA_NOT_FOUND'
        elif candidates or incompatible:
            status = 'EXISTING_E6_OR_INCOMPATIBLE_FOUNDATION_DO_NOT_APPLY_036'
        elif missing_foundation:
            status = 'EXISTING_PARTIAL_FOUNDATION_DO_NOT_APPLY_036'
        else:
            status = 'ALL_13_NAMES_PRESENT_REQUIRE_CONSTRAINT_AND_GRANT_REVIEW'

        stamp = dt.datetime.now(dt.timezone.utc).strftime('%Y%m%dT%H%M%SZ')
        report = {
            'audit':'C1_STUDIO_EXISTING_SCHEMA_COMPATIBILITY_READ_ONLY',
            'generated_utc':stamp,
            'target_db': MAIN,
            'read_only':True,
            'backend_or_frontend_restarted':False,
            'db_modified':False,
            'migration_036_applied':False,
            'status':status,
            'schema':schema_info,
            'existing_tables':existing,
            'functions_and_procedures': [{'name':p,'kind':k} for p,k in fns],
            'expected_foundation_tables':list(expected.keys()),
            'found_expected_tables':shared_tables,
            'missing_foundation_tables':missing_foundation,
            'other_existing_objects':extra_existing,
            'e6_candidate_tables':candidates,
            'overlapping_table_comparison':table_comparison,
            'type_or_column_incompatible_tables':incompatible,
            'caution':'No SQL apply or schema reuse is safe without reviewing existing PK/FK/ownership/data/grants and runtime provider compatibility.'
        }
        OUT.mkdir(mode=0o700,parents=True,exist_ok=True)
        os.chmod(OUT,0o700)
        path = OUT / f'ca_studio_existing_schema_{stamp}.json'
        with os.fdopen(os.open(path,os.O_WRONLY|os.O_CREAT|os.O_EXCL,0o600),'w') as stream:
            json.dump(report,stream,indent=2)
            stream.write('\n')
        print('PASS_C1_STUDIO_EXISTING_SCHEMA_READ_ONLY_AUDIT')
        print('Status:',status)
        print('Existing tables:',len([x for x in existing.values() if x['kind'] in ('r','p')]),
              '| 036 expected:',len(expected))
        print('E6 candidate tables:',', '.join(candidates) if candidates else 'none')
        print('Overlapping table names:', ', '.join(shared_tables) if shared_tables else 'none')
        print('Incompatible column/type overlap:', ', '.join(incompatible) if incompatible else 'none detected')
        print('Report:',path)
        print('NO WRITES. Existing schema untouched. Upload JSON report only (inspect before sharing).')
    return 0

if __name__ == '__main__':
    try:
        raise SystemExit(main())
    except KeyboardInterrupt:
        print('\nCancelled; no database changes.')
        raise SystemExit(130)
