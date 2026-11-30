#!/usr/bin/env python3
"""C1 TEST only: explicitly COMMIT only non-escalating BEAM memberships/view grants.

Reuses the PASS rollback-rehearsal's source/target/receipt checks. Relational
links touching a mismatched business key, an existing status discrepancy,
or an effectively active group are HELD. This is NOT a production cutover.
"""
from __future__ import annotations
import argparse
from datetime import datetime, timezone
from getpass import getpass
import json
import os
from pathlib import Path
import sys
import tempfile

from tests import run_c1_relationship_rehearsal as rehearsal
from tests import run_c1_beam_pg_reconciliation as base

DB = rehearsal.DB
PRIVATE_DIR = rehearsal.RECEIPT.parent
RECEIPT = PRIVATE_DIR / 'c1_relationship_commit_receipt.json'
LOCK_TABLES = rehearsal.LOCK_TABLES


def require(condition, reason):
    if not condition:
        raise RuntimeError(reason)


def safe_identity_map(source_rows, dest_rows, uid_col, key_col, imported_uuids):
    """Classify identifiers; never use a conflicting identity for an access edge."""
    src = {base.uuid_text(x[uid_col], uid_col): x for x in source_rows}
    dst = {base.uuid_text(x[uid_col], uid_col): x for x in dest_rows}
    require(set(src) == set(dst), 'source_target_identity_set_drift')
    imported = {base.uuid_text(x, uid_col) for x in imported_uuids}
    passed = set()
    for ident in src:
        a, b = src[ident], dst[ident]
        if base.normalized(a.get(key_col)) != base.normalized(b.get(key_col)):
            continue
        if ident in imported:
            require(b['is_active'] is False, 'base_import_was_activated')
        elif a.get('is_active') is not b.get('is_active'):
            # Existing account/group with unresolved active-state conflict.
            continue
        passed.add(ident)
    return passed, dst


def permitted_edges(source, target, receipt, memberships, grants):
    """Fail-closed: only safe identity matches and no effective group access."""
    src_users = source['users']
    src_groups = source['groups']
    src_menus = source['menus']
    # All source/target cardinalities and known mismatches already verified by
    # rehearsal.checked_candidates(), before this function is called.
    u_ok, users = safe_identity_map(src_users, target['user_account'], 'user_id', 'username',
                                    receipt['imported_uuids']['users'])
    g_ok, groups = safe_identity_map(src_groups, target['user_group'], 'group_id', 'group_code',
                                     receipt['imported_uuids']['groups'])
    m_ok, menus = safe_identity_map(src_menus, target['menu'], 'menu_id', 'menu_code',
                                    receipt['imported_uuids']['menus'])
    # No membership creates effective access: require inactive user OR group.
    safe_memberships = sorted((u, g) for u, g in memberships if u in u_ok and g in g_ok
                              and (users[u]['is_active'] is False or groups[g]['is_active'] is False))
    # Never install visibility onto an active group: that may immediately grant
    # menu access to active existing memberships outside this import.
    safe_grants = sorted((g, m) for g, m in grants if g in g_ok and m in m_ok
                         and groups[g]['is_active'] is False)
    return safe_memberships, safe_grants


def snapshot_equal_after(conn, old, expected_members, expected_grants):
    now = rehearsal.snapshot(conn)
    for table, key in (('user_account', 'user_id'), ('user_group', 'group_id'), ('menu', 'menu_id')):
        previous = {base.uuid_text(row[key], key): row for row in old[table]}
        current = {base.uuid_text(row[key], key): row for row in now[table]}
        require(len(previous) == len(old[table]) and len(current) == len(now[table])
                and current == previous, 'base_table_changed_' + table)
    member_rows = now['user_group_member']
    grant_rows = now['group_menu_access']
    require(len(member_rows) == len(expected_members) and len(grant_rows) == len(expected_grants),
            'relationship_counts_unexpected')
    got_members = {(base.uuid_text(r['user_id'], 'user_id'), base.uuid_text(r['group_id'], 'group_id'))
                   for r in member_rows}
    got_grants = {(base.uuid_text(r['group_id'], 'group_id'), base.uuid_text(r['menu_id'], 'menu_id'))
                  for r in grant_rows}
    require(got_members == set(expected_members), 'membership_set_unexpected')
    require(got_grants == set(expected_grants), 'menu_visibility_set_unexpected')
    require(all(r['can_view'] is True and r['can_create'] is False and
                r['can_edit'] is False and r['can_delete'] is False for r in grant_rows),
            'permission_escalation_detected')


def save_receipt(document):
    require(PRIVATE_DIR.is_dir() and not PRIVATE_DIR.is_symlink(), 'private_directory_missing')
    s = PRIVATE_DIR.stat()
    require(s.st_uid == os.getuid() and not s.st_mode & 0o077, 'private_directory_unsafe')
    require(not RECEIPT.exists() and not RECEIPT.is_symlink(), 'receipt_already_exists')
    fd, tmp = tempfile.mkstemp(prefix='.c1_relationship_', suffix='.tmp', dir=PRIVATE_DIR)
    try:
        os.fchmod(fd, 0o600)
        with os.fdopen(fd, 'w', encoding='utf8') as stream:
            json.dump(document, stream, indent=2, sort_keys=True)
            stream.write('\n')
            stream.flush()
            os.fsync(stream.fileno())
        os.replace(tmp, RECEIPT)
    finally:
        if os.path.exists(tmp):
            os.unlink(tmp)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--commit-c1-test', action='store_true', required=True)
    parser.add_argument('--pg-host', default='127.0.0.1')
    parser.add_argument('--pg-port', default=5433, type=int)
    parser.add_argument('--pg-user', default='postgres')
    args = parser.parse_args()
    committed = False
    try:
        require((args.pg_host, args.pg_port, args.pg_user) == ('127.0.0.1', 5433, 'postgres'),
                'only_local_c1_test_allowed')
        require(not RECEIPT.exists() and not RECEIPT.is_symlink(), 'already_committed_or_invalid_receipt')
        receipt = rehearsal.check_receipt()
        print('STEP 1/5: fresh BEAM read-only snapshot', flush=True)
        from app.clients.core_api_client import CoreApiClient
        source = base.source_snapshot(CoreApiClient())
        import psycopg
        from psycopg.rows import dict_row
        pw = getpass('PostgreSQL C1 TEST admin password: ')
        opts = dict(host=args.pg_host, port=args.pg_port, user=args.pg_user,
                    password=pw, dbname=DB, connect_timeout=8, row_factory=dict_row)
        print('STEP 2/5: lock C1 TEST, verify receipt and fresh source/target', flush=True)
        with psycopg.connect(**opts, options='-c statement_timeout=30000 -c lock_timeout=5000') as conn:
            try:
                conn.execute('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ')
                conn.execute('LOCK TABLE ' + ', '.join('ca_identity.' + t for t in LOCK_TABLES)
                             + ' IN SHARE ROW EXCLUSIVE MODE')
                identity = conn.execute('SELECT current_database() AS db, current_setting(\'transaction_read_only\') AS ro').fetchone()
                require(identity['db'] == DB and identity['ro'] == 'off', 'wrong_database_or_readonly')
                old = rehearsal.snapshot(conn)
                all_members, all_grants = rehearsal.checked_candidates(source, old, receipt)
                approved_members, approved_grants = permitted_edges(source, old, receipt, all_members, all_grants)
                holds = {'memberships': len(all_members) - len(approved_members),
                         'menu_visibility': len(all_grants) - len(approved_grants)}
                print('STEP 3/5: safe-edge preflight; do not activate users/groups', flush=True)
                print(json.dumps({'candidate_memberships': len(all_members), 'safe_memberships': len(approved_members),
                                  'held_memberships': holds['memberships'], 'candidate_menu_visibility': len(all_grants),
                                  'safe_menu_visibility': len(approved_grants), 'held_menu_visibility': holds['menu_visibility'],
                                  'effective_new_access': False, 'crud_permissions': 0}, indent=2), flush=True)
                require(approved_members or approved_grants, 'no_safe_relationships_to_commit_review_required')
                for u, g in approved_members:
                    conn.execute('INSERT INTO ca_identity.user_group_member (user_id, group_id) VALUES (%s::uuid,%s::uuid)', (u, g))
                for g, m in approved_grants:
                    conn.execute('''INSERT INTO ca_identity.group_menu_access
                                    (group_id,menu_id,can_view,can_create,can_edit,can_delete)
                                    VALUES (%s::uuid,%s::uuid,TRUE,FALSE,FALSE,FALSE)''', (g, m))
                snapshot_equal_after(conn, old, approved_members, approved_grants)
                confirmation = f'COMMIT {len(approved_members)} MEMBERSHIPS {len(approved_grants)} VIEW C1 TEST'
                print('All new edges non-effective while inactive. BEAM reads are not cross-database atomic.', flush=True)
                typed = input('Type exactly ' + repr(confirmation) + ' to COMMIT C1 TEST only: ').strip()
                require(typed == confirmation, 'test_commit_confirmation_missing')
                print('STEP 4/5: COMMIT C1 TEST only', flush=True)
                conn.commit()
                committed = True
            except BaseException:
                if not committed:
                    conn.rollback()
                raise
        print('STEP 5/5: independent read-only verification', flush=True)
        with psycopg.connect(**opts, options='-c default_transaction_read_only=on -c statement_timeout=30000') as verify:
            verify.execute('SET TRANSACTION READ ONLY')
            snapshot_equal_after(verify, old, approved_members, approved_grants)
        save_receipt({
            'kind': 'C1_TEST_SAFE_RELATIONSHIP_IMPORT',
            'status': 'COMMITTED_AND_INDEPENDENTLY_VERIFIED',
            'database': DB,
            'completed_utc': datetime.now(timezone.utc).isoformat(),
            'committed_memberships': [list(pair) for pair in approved_members],
            'committed_menu_visibility': [list(pair) for pair in approved_grants],
            'held_counts': holds,
            'crud_permissions_added': 0,
            'existing_records_updated': 0,
            'user_or_group_activated': False,
            'production_cutover': False,
            'beam_modified': False,
            'legacy_policy_gate': 'DENY_ALL_WRITES',
            'scope': 'separate_explicit_c1_test_relationship_authorization',
        })
        print(json.dumps({
            'status': 'PASS_C1_TEST_SAFE_RELATIONSHIPS_COMMITTED',
            'database': DB,
            'committed_memberships': len(approved_members),
            'committed_view_only_grants': len(approved_grants),
            'held_memberships': holds['memberships'],
            'held_menu_visibility': holds['menu_visibility'],
            'permission_write_granted': False,
            'existing_rows_updated': 0,
            'independent_post_commit_verification': True,
            'private_receipt': str(RECEIPT),
            'production_modified': False,
        }, indent=2))
        return 0
    except BaseException as e:
        print(json.dumps({'status': 'FAILED_AFTER_COMMIT_REVIEW_REQUIRED' if committed else 'FAILED_CLOSED_ROLLED_BACK',
                          'error_type': type(e).__name__, 'detail_suppressed': True,
                          'commit_occurred': committed, 'database': DB}))
        return 1


if __name__ == '__main__':
    sys.exit(main())
