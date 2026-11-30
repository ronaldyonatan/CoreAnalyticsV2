#!/usr/bin/env python3
"""Read-only inventory and collision audit for C1 staging vs existing coreanalytics.

No data migration; never reads password hashes (only SQL-projected Argon2 flag),
voice samples, tokens or session values. Requires psycopg in existing local venv.
"""
from __future__ import annotations

import getpass
import json
import os
from collections import Counter
from datetime import datetime, timezone
from pathlib import Path
import sys

HOST, PORT, USER = '127.0.0.1', 5433, 'postgres'
STAGE, MAIN = 'coreanalytics_c1_migration_test', 'coreanalytics'
CORE = ['user_account', 'user_group', 'menu', 'user_group_member', 'group_menu_access']
REPORT_DIR = Path.home() / 'CoreAnalyticsV2-private-backups' / 'c1-coreanalytics-promotion'


def fail(message: str) -> None:
    raise RuntimeError(message)


def fetch(conn, sql: str):
    return conn.execute(sql).fetchall()


def inspect(conn, database: str):
    if conn.execute('SELECT current_database()').fetchone()[0] != database:
        fail(f'unexpected database connection for {database}')
    tables = {r[0] for r in fetch(conn, "SELECT tablename FROM pg_catalog.pg_tables WHERE schemaname='ca_identity'")}
    missing = set(CORE) - tables
    if missing:
        fail(f'{database}: required Identity tables absent: {sorted(missing)}')
    columns = {
        (r[0], r[1]): {'type': r[2], 'not_null': r[3]}
        for r in fetch(conn, """
          SELECT c.relname, a.attname,
                 pg_catalog.format_type(a.atttypid, a.atttypmod), a.attnotnull
          FROM pg_catalog.pg_attribute a
          JOIN pg_catalog.pg_class c ON c.oid=a.attrelid
          JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace
          WHERE n.nspname='ca_identity' AND c.relkind IN ('r','p')
            AND a.attnum > 0 AND NOT a.attisdropped
        """)
    }
    counts = {}
    for t in sorted(tables):
        if not t.replace('_', '').isalnum():
            fail('Unexpected PostgreSQL table identifier')
        counts[t] = conn.execute(f'SELECT count(*) FROM ca_identity."{t}"').fetchone()[0]

    # Database returns password format Boolean only; no password hash values requested.
    users = [dict(zip(('id','username','active','locked','argon2'), row)) for row in fetch(conn, """
       SELECT user_id::text, username, is_active, is_locked,
              coalesce(left(password_hash,10)='$argon2id$',false)
       FROM ca_identity.user_account ORDER BY lower(username),user_id
    """)]
    groups = [dict(zip(('id','code','active'), row)) for row in fetch(conn, """
       SELECT group_id::text, group_code, is_active FROM ca_identity.user_group ORDER BY group_code
    """)]
    menus = [dict(zip(('id','code','route','active'), row)) for row in fetch(conn, """
       SELECT menu_id::text, menu_code, route_key, is_active FROM ca_identity.menu ORDER BY menu_code
    """)]
    memberships = [tuple(row) for row in fetch(conn, """
       SELECT lower(u.username), g.group_code
       FROM ca_identity.user_group_member gm
       JOIN ca_identity.user_account u ON u.user_id=gm.user_id
       JOIN ca_identity.user_group g ON g.group_id=gm.group_id
       ORDER BY 1,2
    """)]
    grants = [tuple(row) for row in fetch(conn, """
       SELECT g.group_code, m.menu_code, a.can_view, a.can_edit
       FROM ca_identity.group_menu_access a
       JOIN ca_identity.user_group g ON g.group_id=a.group_id
       JOIN ca_identity.menu m ON m.menu_id=a.menu_id
       ORDER BY 1,2
    """)]
    return dict(tables=sorted(tables), columns=columns, counts=counts,
                users=users, groups=groups, menus=menus,
                memberships=memberships, grants=grants)


def unique_map(items, key, label):
    c = Counter(key(x) for x in items)
    dupes = sorted(k for k,v in c.items() if v != 1)
    if dupes:
        fail(f'duplicate logical keys in {label}: {len(dupes)}; manual inspection needed')
    return {key(x): x for x in items}


def flag(v):
    return bool(v)


def compare(stage, main):
    keys_stage = set(stage['columns'])
    keys_main = set(main['columns'])
    changed_types = [f'{t}.{col}' for (t,col) in sorted(keys_stage & keys_main)
                     if stage['columns'][(t,col)] != main['columns'][(t,col)]]

    us = unique_map(stage['users'], lambda u: str(u['username']).casefold(), 'staging users')
    um = unique_map(main['users'], lambda u: str(u['username']).casefold(), 'main users')
    gs = unique_map(stage['groups'], lambda g: g['code'], 'staging groups')
    gm = unique_map(main['groups'], lambda g: g['code'], 'main groups')
    ms = unique_map(stage['menus'], lambda m: m['code'], 'staging menus')
    mm = unique_map(main['menus'], lambda m: m['code'], 'main menus')
    sg = unique_map(stage['grants'], lambda x: (x[0],x[1]), 'staging grants')
    mg = unique_map(main['grants'], lambda x: (x[0],x[1]), 'main grants')

    shared_users = set(us)&set(um)
    shared_groups = set(gs)&set(gm)
    shared_menus = set(ms)&set(mm)
    shared_grants = set(sg)&set(mg)
    ronald = {'staging': None, 'main': None}
    for title, users, membership in [('staging', us, stage['memberships']), ('main', um, main['memberships'])]:
        u = users.get('ronald')
        if u:
            ronald[title] = {
                'present': True, 'active': flag(u['active']), 'locked': flag(u['locked']),
                'argon2_password': flag(u['argon2']),
                'admin_member': ('ronald','ADMIN') in membership,
                'id_matches_other_database': bool('ronald' in us and 'ronald' in um and us['ronald']['id']==um['ronald']['id'])
            }
        else:
            ronald[title] = {'present': False}

    def set_summary(a,b):
        aa, bb = set(a), set(b)
        return {'staging_only_count':len(aa-bb), 'main_only_count':len(bb-aa),
                'shared_count':len(aa&bb)}

    # No personal identities, password hashes, sessions, voice samples, tokens, or emails in report.
    report = {
      'generated_utc':datetime.now(timezone.utc).isoformat(),
      'mode':'READ_ONLY_NO_MUTATIONS',
      'recommendation':'MANUAL_RECONCILIATION_REQUIRED: existing ca_identity and history must be preserved',
      'databases': {'staging':STAGE, 'main':MAIN},
      'tables': {'staging_count':len(stage['tables']), 'main_count':len(main['tables']),
                 'staging_only':sorted(set(stage['tables'])-set(main['tables'])),
                 'main_only':sorted(set(main['tables'])-set(stage['tables']))},
      'columns': {'staging_only': [f'{t}.{c}' for t,c in sorted(keys_stage-keys_main)],
                  'main_only': [f'{t}.{c}' for t,c in sorted(keys_main-keys_stage)],
                  'different_types':changed_types},
      'row_counts': {'staging':stage['counts'], 'main':main['counts']},
      'user_comparison': {**set_summary(us,um),
            'shared_id_mismatch_count':sum(us[k]['id']!=um[k]['id'] for k in shared_users),
            'shared_activation_or_lock_mismatch_count':sum((us[k]['active'],us[k]['locked']) != (um[k]['active'],um[k]['locked']) for k in shared_users),
            'shared_password_format_mismatch_count':sum(bool(us[k]['argon2'])!=bool(um[k]['argon2']) for k in shared_users),
            'ronald': ronald},
      'group_comparison': {**set_summary(gs,gm),
            'shared_id_mismatch_count':sum(gs[k]['id']!=gm[k]['id'] for k in shared_groups),
            'shared_activation_mismatch_count':sum(gs[k]['active']!=gm[k]['active'] for k in shared_groups),
            'staging_only_codes':sorted(set(gs)-set(gm)),
            'main_only_codes':sorted(set(gm)-set(gs))},
      'menu_comparison': {**set_summary(ms,mm),
            'shared_id_mismatch_count':sum(ms[k]['id']!=mm[k]['id'] for k in shared_menus),
            'shared_activation_or_route_mismatch_count':sum(
               (ms[k]['active'],ms[k]['route']) != (mm[k]['active'],mm[k]['route']) for k in shared_menus),
            'staging_only_codes':sorted(set(ms)-set(mm)),
            'main_only_codes':sorted(set(mm)-set(ms))},
      'membership_comparison':set_summary(stage['memberships'],main['memberships']),
      'grant_comparison': {**set_summary(sg,mg),
          'shared_permission_mismatch_count':sum(sg[k][2:]!=mg[k][2:] for k in shared_grants),
          'staging_only_group_menu':sorted([{'group':k[0], 'menu':k[1]} for k in (set(sg)-set(mg))], key=lambda x:(x['group'],x['menu'])),
          'main_only_group_menu':sorted([{'group':k[0], 'menu':k[1]} for k in (set(mg)-set(sg))], key=lambda x:(x['group'],x['menu']))},
      'credential_protection':'Password hashes, reset tokens, sessions, voice profile contents never selected or exported',
      'production_writes_performed':False
    }
    return report


def main():
    if sys.platform != 'darwin':
        fail('Designed for local Mac trial only')
    try:
        import psycopg
    except ImportError:
        fail('Run via voice-auth-backend/.venv-local-full/bin/python')
    pw = getpass.getpass('PostgreSQL postgres password (local 127.0.0.1:5433): ')
    if not pw or '\n' in pw:
        fail('Password cannot be empty or multiline')
    report_data = {}
    for name in (STAGE, MAIN):
        with psycopg.connect(host=HOST, port=PORT, dbname=name,
                             user=USER, password=pw, connect_timeout=8,
                             options='-c default_transaction_read_only=on -c statement_timeout=30000') as con:
            con.execute('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY')
            report_data[name] = inspect(con, name)
    result = compare(report_data[STAGE], report_data[MAIN])
    REPORT_DIR.mkdir(parents=True, exist_ok=True)
    os.chmod(REPORT_DIR,0o700)
    filename = REPORT_DIR / f'identity_diff_readonly_{datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%SZ")}.json'
    with filename.open('x',encoding='utf-8') as fh:
        os.fchmod(fh.fileno(),0o600)
        json.dump(result,fh,indent=2,ensure_ascii=False)
        fh.write('\n')
    print('PASS_C1_READ_ONLY_IDENTITY_DIFF')
    print('REPORT:',filename)
    print('SUMMARY (no personal details):')
    print(json.dumps({k:result[k] for k in ('tables','user_comparison','group_comparison','menu_comparison','membership_comparison','grant_comparison')},indent=2))
    print('NO WRITES PERFORMED. Review target reconciliation before switching login.')


if __name__ == '__main__':
    try:
        main()
    except Exception as exc:
        print(f'STOP_C1_READ_ONLY_AUDIT: {type(exc).__name__}: {exc}',file=sys.stderr)
        raise SystemExit(2)
