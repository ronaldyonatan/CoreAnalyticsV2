#!/usr/bin/env python3
"""C1 TEST only: rehearse 4 BEAM memberships and 19 view grants, ALWAYS ROLLBACK.

Reuses the verified read-only BEAM snapshot and committed-base receipt. Never
changes production, existing rows, active states, or CRUD privileges. Running
this rehearsal is NOT authorization to COMMIT the relationship import.
"""
from __future__ import annotations
import argparse
from getpass import getpass
import json
import os
from pathlib import Path
import stat
import sys

from tests import run_c1_beam_pg_reconciliation as base

DB = 'coreanalytics_c1_test'
RECEIPT = Path('c1_private_review/c1_base_import_commit_receipt.json')
EXPECTED_SOURCE = {'users': 9, 'groups': 4, 'menus': 11, 'memberships': 4, 'grants': 19}
LOCK_TABLES = ('user_account', 'user_group', 'menu', 'user_group_member', 'group_menu_access')


def ensure(condition, message):
    if not condition:
        raise RuntimeError(message)


def check_receipt():
    folder = RECEIPT.parent
    ensure(not folder.is_symlink() and folder.is_dir(), 'private_directory_invalid')
    folder_stat = folder.stat()
    ensure(folder_stat.st_uid == os.getuid() and not folder_stat.st_mode & 0o077, 'private_directory_permissions_invalid')
    ensure(not RECEIPT.is_symlink() and RECEIPT.is_file(), 'commit_receipt_missing_or_symlink')
    info = RECEIPT.stat()
    ensure(stat.S_ISREG(info.st_mode) and info.st_uid == os.getuid() and not info.st_mode & 0o077,
           'commit_receipt_permissions_invalid')
    with RECEIPT.open(encoding='utf8') as file:
        receipt = json.load(file)
    ensure(receipt.get('kind') == 'C1_TEST_INACTIVE_BASE_IMPORT'
           and receipt.get('status') == 'COMMITTED_AND_INDEPENDENTLY_VERIFIED'
           and receipt.get('database') == DB
           and receipt.get('counts') == {'users': 5, 'groups': 3, 'menus': 11}
           and receipt.get('memberships_added') == 0
           and receipt.get('menu_visibility_added') == 0
           and receipt.get('crud_grants_added') == 0,
           'base_commit_receipt_invalid')
    uuids = receipt.get('imported_uuids', {})
    for name, count in (('users', 5), ('groups', 3), ('menus', 11)):
        values = uuids.get(name)
        ensure(isinstance(values, list) and len(values) == count
               and len({base.uuid_text(v, name) for v in values}) == count, 'receipt_uuids_invalid')
    return receipt


def snapshot(conn):
    data = {}
    for table in base.TABLES:
        data[table] = list(conn.execute('SELECT * FROM ca_identity.' + table).fetchall())
        ensure(len(data[table]) <= base.MAX_ENTITIES, 'target_size_limit')
    return data


def checked_candidates(source, target, receipt):
    ensure({k: len(source[k]) for k in ('users', 'groups', 'menus')} ==
           {k: EXPECTED_SOURCE[k] for k in ('users', 'groups', 'menus')}, 'beam_base_counts_drift')
    ensure(len(source['memberships']) == 4 and len(source['grants']) == 19, 'beam_relationship_count_drift')
    ensure({k: len(target[t]) for k, t in [('users', 'user_account'), ('groups', 'user_group'), ('menus', 'menu')]} ==
           {'users': 9, 'groups': 4, 'menus': 11}, 'pg_base_counts_drift')

    sources = {
        'users': {base.uuid_text(row['user_id'], 'user_id'): row for row in source['users']},
        'groups': {base.uuid_text(row['group_id'], 'group_id'): row for row in source['groups']},
        'menus': {base.uuid_text(row['menu_id'], 'menu_id'): row for row in source['menus']},
    }
    dests = {
        'users': {base.uuid_text(row['user_id'], 'user_id'): row for row in target['user_account']},
        'groups': {base.uuid_text(row['group_id'], 'group_id'): row for row in target['user_group']},
        'menus': {base.uuid_text(row['menu_id'], 'menu_id'): row for row in target['menu']},
    }
    for entity in sources:
        ensure(set(sources[entity]) == set(dests[entity]), 'unresolved_base_uuid_' + entity)
        code = {'users': 'username', 'groups': 'group_code', 'menus': 'menu_code'}[entity]
        # Historical 3 business-key mismatches are acknowledged but must not
        # escalate authorization. Refuse any new mismatch against the baseline
        # known to pre-date base import.
        mismatches = sum(base.normalized(sources[entity][uid].get(code)) !=
                         base.normalized(dests[entity][uid].get(code)) for uid in sources[entity])
        ensure(mismatches == {'users': 2, 'groups': 1, 'menus': 0}[entity],
               'identity_business_key_drift_' + entity)
        for uid in receipt['imported_uuids'][entity]:
            key = base.uuid_text(uid, entity)
            ensure(key in dests[entity] and dests[entity][key]['is_active'] is False,
                   'imported_identity_missing_or_activated_' + entity)

    actual_memberships = {(base.uuid_text(r['user_id'], 'user_id'), base.uuid_text(r['group_id'], 'group_id'))
                          for r in target['user_group_member']}
    actual_grants = {(base.uuid_text(r['group_id'], 'group_id'), base.uuid_text(r['menu_id'], 'menu_id'))
                     for r in target['group_menu_access']}
    ensure(not actual_memberships and not actual_grants, 'unexpected_existing_target_relationships')
    ensure(len(source['memberships'] - actual_memberships) == 4, 'membership_drift')
    ensure(len(source['grants'] - actual_grants) == 19, 'menu_view_drift')
    ensure(set(u for u, g in source['memberships']) <= set(dests['users'])
           and set(g for u, g in source['memberships']) <= set(dests['groups']),
           'membership_foreign_reference_unknown')
    ensure(set(g for g, m in source['grants']) <= set(dests['groups'])
           and set(m for g, m in source['grants']) <= set(dests['menus']),
           'menu_grant_foreign_reference_unknown')
    return sorted(source['memberships']), sorted(source['grants'])


def rehearse(conn, memberships, grants):
    conn.execute('SELECT pg_advisory_xact_lock(%s,%s)', (130014, 1))
    for user_id, group_id in memberships:
        conn.execute('''INSERT INTO ca_identity.user_group_member (user_id,group_id)
                        VALUES (%s::uuid,%s::uuid)''', (user_id, group_id))
    for group_id, menu_id in grants:
        conn.execute('''INSERT INTO ca_identity.group_menu_access
                        (group_id,menu_id,can_view,can_create,can_edit,can_delete)
                        VALUES (%s::uuid,%s::uuid,TRUE,FALSE,FALSE,FALSE)''', (group_id, menu_id))
    memberships_after = conn.execute('SELECT user_id,group_id FROM ca_identity.user_group_member').fetchall()
    grants_after = conn.execute('''SELECT group_id,menu_id,can_view,can_create,can_edit,can_delete
                                  FROM ca_identity.group_menu_access''').fetchall()
    pairs_membership = {(base.uuid_text(r['user_id'], 'user_id'), base.uuid_text(r['group_id'], 'group_id'))
                        for r in memberships_after}
    pairs_grant = {(base.uuid_text(r['group_id'], 'group_id'), base.uuid_text(r['menu_id'], 'menu_id'))
                   for r in grants_after}
    ensure(pairs_membership == set(memberships) and len(memberships_after) == 4,
           'inserted_memberships_mismatch')
    ensure(pairs_grant == set(grants) and len(grants_after) == 19,
           'inserted_menu_grants_mismatch')
    ensure(all(row['can_view'] is True and row['can_create'] is False and
               row['can_edit'] is False and row['can_delete'] is False for row in grants_after),
           'unsafe_crud_or_visibility')


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument('--simulate-rollback', action='store_true', required=True)
    p.add_argument('--pg-host', default='127.0.0.1')
    p.add_argument('--pg-port', type=int, default=5433)
    p.add_argument('--pg-user', default='postgres')
    args = p.parse_args()
    try:
        ensure(args.pg_host == '127.0.0.1' and args.pg_port == 5433 and args.pg_user == 'postgres',
               'only_local_c1_test_allowed')
        receipt = check_receipt()
        from app.clients.core_api_client import CoreApiClient
        print('STEP 1/4: fresh BEAM read-only snapshot; contents suppressed', flush=True)
        src = base.source_snapshot(CoreApiClient())
        import psycopg
        from psycopg.rows import dict_row
        password = getpass('PostgreSQL C1 TEST admin password: ')
        opts = dict(host=args.pg_host, port=args.pg_port, user=args.pg_user,
                    password=password, dbname=DB, connect_timeout=8, row_factory=dict_row)
        print('STEP 2/4: lock C1 TEST tables and validate source/target/receipt', flush=True)
        with psycopg.connect(**opts, options='-c statement_timeout=30000 -c lock_timeout=5000') as conn:
            try:
                conn.execute('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ')
                conn.execute('LOCK TABLE ' + ','.join('ca_identity.' + t for t in LOCK_TABLES)
                             + ' IN SHARE ROW EXCLUSIVE MODE')
                identity = conn.execute('SELECT current_database() AS db, current_setting(\'transaction_read_only\') AS ro').fetchone()
                ensure(identity['db'] == DB and identity['ro'] == 'off', 'wrong_database_or_read_only')
                old = snapshot(conn)
                members, grants = checked_candidates(src, old, receipt)
                print('STEP 3/4: simulate 4 memberships and 19 view-only grants', flush=True)
                rehearse(conn, members, grants)
            finally:
                conn.rollback()
        print('STEP 4/4: independent read-only verification after ROLLBACK', flush=True)
        with psycopg.connect(**opts, options='-c default_transaction_read_only=on -c statement_timeout=30000') as conn:
            conn.execute('SET TRANSACTION READ ONLY')
            now = snapshot(conn)
            ensure(now == old, 'post_rollback_database_changed')
        print(json.dumps({
            'status': 'PASS_C1_RELATIONSHIP_ROLLBACK_REHEARSAL', 'database': DB,
            'simulated_memberships': len(members), 'simulated_view_only_grants': len(grants),
            'crud_privileges_added': False, 'existing_rows_updated': 0,
            'independent_rollback_verified': True, 'no_migration_committed': True,
            'production_modified': False,
        }, indent=2))
        return 0
    except Exception as err:
        print(json.dumps({'status': 'FAILED_CLOSED', 'error_type': type(err).__name__,
                          'detail_suppressed': True, 'no_commit_path': True}))
        return 1


if __name__ == '__main__':
    sys.exit(main())
