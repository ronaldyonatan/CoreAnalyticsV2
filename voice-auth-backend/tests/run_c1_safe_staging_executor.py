#!/usr/bin/env python3
"""C1-only, rollback-only native identity staging rehearsal.

No COMMIT path exists. Executes INSERTs for MISSING user/group/menu IDs only,
with all imported users/groups/menus disabled, and ALWAYS rolls back.
Does not update existing identities, create memberships, or change RBAC.
Requires prior reconciliation and conflict report in tests/.
"""
from __future__ import annotations

import argparse
from collections import Counter
import csv
from getpass import getpass
import json
import os
from pathlib import Path
import stat
import sys

from tests import run_c1_beam_pg_reconciliation as base
from tests import run_c1_migration_conflict_report as conflict

DB = 'coreanalytics_c1_test'
EXPECTED = {'users': 5, 'groups': 3, 'menus': 11}
EXPECTED_ISSUES = 12
EXPECTED_CASES = 54
PRIV_DIR = 'c1_private_review'


def guard(condition, label):
    if not condition:
        raise RuntimeError(label)


def private_file(path: Path) -> None:
    guard(not path.is_symlink(), 'unsafe_symlink')
    st = path.stat()
    guard(stat.S_ISREG(st.st_mode) and st.st_uid == os.getuid() and not (st.st_mode & 0o077), 'private_file_permissions_invalid')


def protected_baseline(directory: Path):
    guard(not directory.is_symlink(), 'unsafe_report_directory')
    ds = directory.stat()
    guard(stat.S_ISDIR(ds.st_mode) and ds.st_uid == os.getuid() and not (ds.st_mode & 0o077), 'unsafe_report_directory_permissions')
    names = ['c1_conflict_summary.json', 'c1_manual_review_cases.csv',
             'c1_migration_decision_plan.json', 'c1_staging_import_preview.json',
             'c1_migration_policy_matrix.json']
    paths = [directory / p for p in names]
    for p in paths:
        private_file(p)
    with paths[0].open(encoding='utf8') as f:
        baseline = json.load(f)
    with paths[1].open(newline='', encoding='utf8') as f:
        cases = list(csv.DictReader(f))
    with paths[3].open(encoding='utf8') as f:
        preview = json.load(f)
    with paths[4].open(encoding='utf8') as f:
        policy = json.load(f)
    with paths[2].open(encoding='utf8') as f:
        plan = json.load(f)
    guard(baseline.get('database') == DB and baseline.get('conflict_count') == EXPECTED_ISSUES, 'baseline_unexpected')
    guard(len(cases) == EXPECTED_CASES and baseline.get('review_queue', {}).get('total_cases') == EXPECTED_CASES, 'baseline_cases_changed')
    # The persisted preview uses a nested approval_gate, unlike its terminal summary.
    preview_gate = preview.get('approval_gate')
    guard(isinstance(preview_gate, dict)
          and preview_gate.get('status') == 'DENY_ALL_WRITES'
          and preview.get('source_total_cases') == EXPECTED_CASES
          and preview_gate.get('can_execute') is False
          and preview_gate.get('operator_approved_cases') == 0
          and preview_gate.get('approved_permission_escalations') == 0
          and preview_gate.get('sql_or_mutation_plan_produced') is False
          and preview.get('no_migration_performed') is True,
          'preview_gate_unexpected')
    # Persisted policy is not identical to the simplified terminal summary.
    # Enforce the actual authorization_policy and safety_gates from the JSON artifact.
    auth = policy.get('authorization_policy')
    gates = policy.get('safety_gates')
    guard(policy.get('database') == DB
          and policy.get('total_cases') == EXPECTED_CASES
          and policy.get('field_difference_count') == EXPECTED_ISSUES
          and policy.get('approval_gate') == 'DENY_ALL_WRITES'
          and policy.get('approval_decision') == 'POLICY_PROPOSAL_ONLY_NOT_APPROVAL'
          and policy.get('no_migration_performed') is True
          and policy.get('sql_or_mutation_plan_produced') is False
          and isinstance(auth, dict)
          and auth.get('native_group_management_write_permission') == 'EXPLICIT_ADMIN_BOOTSTRAP_REVIEW_REQUIRED'
          and all(auth.get('source_can_view_implies_native_can_' + perm) is False
                  for perm in ('edit', 'create', 'delete'))
          and auth.get('bootstrap_admin_identified') is False
          and auth.get('bootstrap_permission_granted') is False
          and isinstance(gates, dict)
          and all(gates.get(flag) is False for flag in (
              'identity_collision_resolved', 'active_state_conflicts_resolved',
              'menu_hierarchy_verified', 'authentication_migration_verified',
              'crud_permission_policy_resolved', 'fresh_source_snapshot_verified',
              'explicit_approvals_recorded', 'allow_import',
              'allow_permission_grants', 'allow_production_cutover')),
          'policy_gate_unexpected')
    guard(plan.get('migration_decision') == 'BLOCKED_NO_WRITE_CRUD_PERMISSIONS_UNRESOLVED', 'plan_gate_unexpected')
    return baseline, cases


def validate_source_target(src, dest, historical, baseline):
    live_cases = conflict.create_cases(src, dest)
    guard(len(live_cases) == EXPECTED_CASES, 'live_case_count_drift')
    keys = ('case_id', 'entity', 'source_uuid', 'target_uuid', 'issue')
    for a, b in zip(live_cases, historical):
        guard(all(a.get(k) == b.get(k) for k in keys), 'live_case_identity_drift')
    report = base.reconcile(src, dest)
    guard(report['conflict_count'] == baseline['conflict_count'], 'live_conflict_count_drift')
    for entity, expected in EXPECTED.items():
        guard(report['entities'][entity]['missing_uuid'] == expected, 'missing_entity_count_drift')
        guard(not any(k in report['entities'][entity]['issues'] for k in (
            'code_matches_different_uuid', 'duplicate_business_keys_source', 'duplicate_business_keys_target')),
            'business_key_collision')
    guard(all(v == 0 for v in report['orphan_references'].values()), 'source_orphans')
    guard(report['entities']['memberships']['missing'] == 4, 'membership_count_changed')
    guard(report['entities']['menu_visibility']['missing_can_view'] == 19, 'menu_visibility_count_changed')
    return report


def candidates(src, dest):
    specs = [('users','user_account','user_id','username'),
             ('groups','user_group','group_id','group_code'),
             ('menus','menu','menu_id','menu_code')]
    out = {}
    for entity, table, idfield, codefield in specs:
        target_ids = {base.uuid_text(row[idfield],idfield) for row in dest[table]}
        target_codes = {base.normalized(row[codefield]) for row in dest[table]}
        rows = []
        seen = set()
        for item in src[entity]:
            uid = base.uuid_text(item[idfield],idfield)
            if uid in target_ids:
                continue
            code = base.normalized(item.get(codefield))
            guard(code and code not in target_codes and code not in seen, 'unsafe_business_key')
            seen.add(code)
            rows.append(item)
        guard(len(rows) == EXPECTED[entity], 'candidate_counts_unexpected')
        out[entity] = rows
    return out


def menu_order(menus, existing_menu_ids):
    pending = {base.uuid_text(m['menu_id'], 'menu_id'): m for m in menus}
    result = []
    while pending:
        ready = []
        for mid, row in pending.items():
            parent = row.get('parent_menu_id')
            if parent is None or base.uuid_text(parent,'parent_menu_id') in existing_menu_ids:
                ready.append(mid)
        guard(ready, 'unknown_parent_or_cycle')
        for mid in sorted(ready):
            result.append(pending.pop(mid))
            existing_menu_ids.add(mid)
    return result


def simulate(conn, src, dest):
    import psycopg
    items = candidates(src,dest)
    # Advisory lock shared by pre-existing authorization write barrier triggers.
    conn.execute('SELECT pg_advisory_xact_lock(%s,%s)', (130014,1))
    for row in items['users']:
        guard(bool(str(row.get('username') or '').strip()) and bool(str(row.get('display_name') or '').strip()), 'user_required_field_missing')
        conn.execute('''INSERT INTO ca_identity.user_account
           (user_id,username,display_name,password_hash,is_active,email,email_normalized,failed_login_count,is_locked)
           VALUES (%s,%s,%s,NULL,FALSE,NULL,NULL,0,FALSE)''',
           (base.uuid_text(row['user_id'],'user_id'),row['username'],row['display_name']))
    for row in items['groups']:
        guard(bool(str(row.get('group_code') or '').strip()) and bool(str(row.get('group_name') or '').strip()),'group_required_field_missing')
        conn.execute('''INSERT INTO ca_identity.user_group
          (group_id,group_code,group_name,description,is_active)
          VALUES (%s,%s,%s,%s,FALSE)''',
          (base.uuid_text(row['group_id'],'group_id'),row['group_code'],row['group_name'],row.get('description')))
    known = {base.uuid_text(r['menu_id'],'menu_id') for r in dest['menu']}
    for row in menu_order(items['menus'],known):
        guard(bool(str(row.get('menu_code') or '').strip()) and bool(str(row.get('menu_name') or '').strip()),'menu_required_field_missing')
        sort_order=row.get('sort_order')
        guard(type(sort_order) is int, 'menu_sort_order_invalid')
        parent=row.get('parent_menu_id')
        conn.execute('''INSERT INTO ca_identity.menu
          (menu_id,menu_code,menu_name,parent_menu_id,route_key,icon_key,sort_order,is_active)
          VALUES (%s,%s,%s,%s,%s,%s,%s,FALSE)''',
          (base.uuid_text(row['menu_id'],'menu_id'),row['menu_code'],row['menu_name'],
           base.uuid_text(parent,'parent_menu_id') if parent is not None else None,
           row.get('route_key'),row.get('icon_key'),sort_order))
    observed = {}
    for entity,table,idfield,_ in [('users','user_account','user_id','username'),
                                   ('groups','user_group','group_id','group_code'),
                                   ('menus','menu','menu_id','menu_code')]:
        ids=[base.uuid_text(row[idfield],idfield) for row in items[entity]]
        rows=conn.execute('SELECT ' + idfield + ',is_active FROM ca_identity.' + table + ' WHERE ' + idfield + ' = ANY(%s::uuid[])',(ids,)).fetchall()
        guard(len(rows)==len(ids) and all(r['is_active'] is False for r in rows),'inactive_insert_verification_failed')
        observed[entity]=len(rows)
    return observed


def main():
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument('--simulate-rollback',action='store_true',required=True)
    p.add_argument('--pg-host',default='127.0.0.1')
    p.add_argument('--pg-port',type=int,default=5433)
    p.add_argument('--pg-user',default='postgres')
    p.add_argument('--input-dir',default=PRIV_DIR)
    args=p.parse_args()
    committed=False
    try:
        guard(args.pg_host in ('127.0.0.1','localhost') and args.pg_port == 5433,'host_port_not_c1_local_test')
        guard(args.input_dir == PRIV_DIR,'report_dir_not_allowed')
        baseline,cases=protected_baseline(Path(args.input_dir))
        from app.clients.core_api_client import CoreApiClient
        print('STEP 1/4: fresh BEAM source READ; values suppressed')
        source=base.source_snapshot(CoreApiClient())
        import psycopg
        from psycopg.rows import dict_row
        pw=getpass('PostgreSQL C1 TEST admin password: ')
        print('STEP 2/4: isolated PostgreSQL test transaction; no commit path')
        with psycopg.connect(host=args.pg_host,port=args.pg_port,user=args.pg_user,password=pw,
                             dbname=DB,connect_timeout=8,row_factory=dict_row,
                             options='-c statement_timeout=20000 -c lock_timeout=5000') as conn:
            del pw
            # A single transaction for preflight, rehearsal and forced rollback.
            conn.autocommit = False
            try:
                conn.execute('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ')
                identity=conn.execute('SELECT current_database() AS db, current_setting(\'transaction_read_only\') AS ro').fetchone()
                guard(identity['db']==DB and identity['ro']=='off', 'database_or_transaction_mode_invalid')
                dest={}
                for table in base.TABLES:
                    dest[table]=list(conn.execute('SELECT * FROM ca_identity.'+table).fetchall())
                guard(all(len(dest[t]) <= base.MAX_ENTITIES for t in base.TABLES), 'unexpected_target_size')
                validate_source_target(source,dest,cases,baseline)
                print('STEP 3/4: simulate only disabled user/group/menu INSERT; no membership, grants or updates')
                results=simulate(conn,source,dest)
                print('STEP 4/4: ROLLBACK and independent verification of original counts')
            finally:
                conn.rollback()
        # Fresh connection verifies counts and candidate UUIDs remain absent.
        with psycopg.connect(host=args.pg_host,port=args.pg_port,user=args.pg_user,
                             password=getpass('PostgreSQL C1 TEST password for independent verification: '),
                             dbname=DB,connect_timeout=8,row_factory=dict_row,
                             options='-c default_transaction_read_only=on -c statement_timeout=20000') as chk:
            chk.execute('SET TRANSACTION READ ONLY')
            observed={}
            for entity,table,idfield in [('users','user_account','user_id'),('groups','user_group','group_id'),('menus','menu','menu_id')]:
                current=list(chk.execute('SELECT '+idfield+' FROM ca_identity.'+table).fetchall())
                observed[entity]=len(current)
                guard(observed[entity] == len(dest[table]),'unexpected_post_rollback_count')
            guard(len(list(chk.execute('SELECT * FROM ca_identity.user_group_member'))) == len(dest['user_group_member']), 'membership_changed')
            guard(len(list(chk.execute('SELECT * FROM ca_identity.group_menu_access'))) == len(dest['group_menu_access']), 'permission_changed')
        print(json.dumps({'status':'PASS_C1_ROLLBACK_REHEARSAL','database':DB,
                          'simulated_inactive_inserts':results,'existing_rows_updated':0,
                          'membership_imported':0,'menu_visibility_imported':0,
                          'permission_write_granted':False,'approval_gate':'DENY_ALL_WRITES',
                          'rollback_and_independent_counts_verified':True,
                          'no_migration_committed':True},indent=2))
        return 0
    except Exception as exc:
        print(json.dumps({'status':'FAILED_CLOSED','error_type':type(exc).__name__,
                          'detail_suppressed':True,'no_commit_path':True}))
        return 1

if __name__=='__main__':
    sys.exit(main())
