#!/usr/bin/env python3
"""Explicitly commit the previously rehearsed fresh BEAM identity import to CLEAN C1 test.

ONLY coreanalytics_c1_migration_test at 127.0.0.1:5433, run with --commit-clean-test.
Always import users/groups/menus as inactive, passwords NULL, CRUD grants FALSE.
The old C1 test and production are never database connection targets for DML.

This script deliberately reuses the exact insert and verification code from the
rollback rehearsal. It NEVER changes legacy migration approval files.
"""
from __future__ import annotations

import argparse
from datetime import datetime, timezone
from getpass import getpass
import hashlib
import json
import os
from pathlib import Path
import sys
import tempfile

from tests import run_c1_beam_pg_reconciliation as base
from tests import run_c1_clean_staging_bootstrap as bootstrap
from tests import run_c1_clean_staging_rehearsal as rehearsal

DB = 'coreanalytics_c1_migration_test'
CONFIRMATION = 'COMMIT 47 INACTIVE C1 CLEAN TEST'
RECEIPT_DIR = Path('c1_private_review')
RECEIPT_NAME = 'c1_clean_staging_full_import_receipt.json'


def require(ok, reason):
    if not ok:
        raise RuntimeError(reason)


def private_receipt(data):
    """Create a receipt safely, without replacing a pre-existing file."""
    directory = RECEIPT_DIR
    if not directory.exists():
        directory.mkdir(mode=0o700)
    require(directory.is_dir() and not directory.is_symlink(), 'unsafe_receipt_directory')
    require((directory.stat().st_mode & 0o077) == 0, 'private_directory_permissions_invalid')
    dest = directory / RECEIPT_NAME
    require(not dest.exists() and not dest.is_symlink(), 'receipt_already_exists')
    fd, tmppath = tempfile.mkstemp(prefix='.c1_clean_commit_', suffix='.tmp', dir=directory)
    try:
        os.fchmod(fd, 0o600)
        with os.fdopen(fd, 'w', encoding='utf-8') as fh:
            json.dump(data, fh, indent=2, sort_keys=True)
            fh.write('\n')
            fh.flush()
            os.fsync(fh.fileno())
        require(not dest.exists() and not dest.is_symlink(), 'receipt_already_exists')
        # Link fails atomically if receipt exists; no overwrite of previous audit.
        os.link(tmppath, dest)
    finally:
        if os.path.exists(tmppath):
            os.unlink(tmppath)
    return dest


def row_ids(source):
    return {
        entity: sorted(base.uuid_text(r[field], field) for r in source[entity])
        for entity, field in (
            ('users','user_id'), ('groups','group_id'), ('menus','menu_id'))
    }


def tuple_set_fingerprint(pairs):
    payload = '\n'.join(':'.join(pair) for pair in sorted(pairs)).encode('utf-8')
    return hashlib.sha256(payload).hexdigest()


def read_source():
    from app.clients.core_api_client import CoreApiClient
    source = base.source_snapshot(CoreApiClient())
    rehearsal.unique_source(source)
    # Source can be read by BEAM only sequentially, not under a shared xact.
    return source


def run(args):
    require(args.pg_host == '127.0.0.1' and args.pg_port == 5433 and args.pg_user == 'postgres',
            'local_test_postgresql_only')
    require(DB == bootstrap.TARGET == rehearsal.DB, 'fixed_clean_test_database_mismatch')
    require(rehearsal.EXPECTED == {'users':9,'groups':4,'menus':11,'memberships':4,'grants':19},
            'expected_rehearsal_inventory_changed')
    require(not (RECEIPT_DIR / RECEIPT_NAME).exists(), 'receipt_exists_refuse_repeat')
    require(not (RECEIPT_DIR / RECEIPT_NAME).is_symlink(), 'receipt_symlink_not_allowed')

    import psycopg
    from psycopg.rows import dict_row

    print('STEP 1/5: fresh BEAM READ snapshot and source identity validation', flush=True)
    source = read_source()
    password = getpass('PostgreSQL CLEAN STAGING admin password: ')
    kw = dict(host=args.pg_host, port=args.pg_port, user=args.pg_user,
              password=password, connect_timeout=8, row_factory=dict_row)
    print('STEP 2/5: verify source C1 schema fingerprint (READ ONLY)', flush=True)
    with psycopg.connect(dbname=bootstrap.SOURCE, **kw,
                         options='-c default_transaction_read_only=on -c statement_timeout=30000') as src:
        src.execute('SET TRANSACTION READ ONLY')
        require(src.execute('SELECT current_database() AS db').fetchone()['db'] == bootstrap.SOURCE,
                'source_test_database_mismatch')
        schema = bootstrap.fingerprint(src)

    committed = False
    try:
        print('STEP 3/5: lock CLEAN STAGING; validate empty tables; insert and verify 47 records', flush=True)
        with psycopg.connect(dbname=DB, **kw,
                             options='-c statement_timeout=45000 -c lock_timeout=5000') as conn:
            try:
                conn.execute('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ')
                require(conn.execute('SELECT current_database() AS db').fetchone()['db'] == DB,
                        'target_database_mismatch')
                # Lock before the first target snapshot read.
                conn.execute('LOCK TABLE ' + ', '.join('ca_identity."' + table + '"' for table in schema['tables']) +
                             ' IN SHARE ROW EXCLUSIVE MODE')
                before, _ = bootstrap.empty_and_safe(conn, schema)
                require(len(before) == 14, 'unexpected_identity_schema_table_count')
                rehearsal.insert_source(conn, source)
                prepared = rehearsal.verify(conn, source, schema['tables'])
                require(prepared == {
                    **{name: 0 for name in schema['tables']},
                    'user_account':9, 'user_group':4, 'menu':11,
                    'user_group_member':4, 'group_menu_access':19
                }, 'staged_counts_invalid')
                print(json.dumps({
                    'target_database': DB,
                    'prepared_inactive': {'users':9, 'groups':4, 'menus':11},
                    'prepared_relationships': {'memberships':4, 'can_view':19},
                    'password_hashes_copied':0,
                    'crud_permissions_added':0,
                    'cutover_allowed':False,
                }, indent=2), flush=True)
                print('BEAM sequential reads are NOT a cross-database atomic snapshot.',flush=True)
                answer = input('Type exactly '+repr(CONFIRMATION)+' to COMMIT clean C1 test only: ').strip()
                require(answer == CONFIRMATION, 'operator_did_not_authorize_clean_test_commit')
                print('STEP 4/5: COMMIT to CLEAN C1 staging test only',flush=True)
                conn.commit()
                committed = True
            except BaseException:
                if not committed:
                    conn.rollback()
                raise

        print('STEP 5/5: independently verify all 14 tables and exact identity/relationship sets',flush=True)
        with psycopg.connect(dbname=DB, **kw,
                             options='-c default_transaction_read_only=on -c statement_timeout=30000') as verify_conn:
            verify_conn.execute('SET TRANSACTION READ ONLY')
            require(verify_conn.execute('SELECT current_database() AS db').fetchone()['db'] == DB,
                    'verification_database_mismatch')
            # verify() checks exact source UUIDs, membership tuples, grants, no
            # passwords, no active identities and zero CRUD permissions.
            verified = rehearsal.verify(verify_conn, source, schema['tables'])
            require(verified == prepared, 'independent_committed_counts_mismatch')
        ids = row_ids(source)
        receipt = private_receipt({
            'kind':'C1_CLEAN_TEST_BEAM_INITIAL_IDENTITY_IMPORT',
            'status':'COMMITTED_AND_INDEPENDENTLY_VERIFIED',
            'database':DB,
            'completed_utc':datetime.now(timezone.utc).isoformat(),
            'counts':verified,
            'imported_identity_uuids':ids,
            'membership_set_sha256':tuple_set_fingerprint(source['memberships']),
            'menu_visibility_set_sha256':tuple_set_fingerprint(source['grants']),
            'identities_active':0,
            'password_hashes_copied':0,
            'crud_permissions_added':0,
            'beam_snapshot_consistency':'SEQUENTIAL_READS_NOT_ATOMIC',
            'scope':'EXPLICIT_CLEAN_C1_TEST_ONLY_COMMIT',
            'cutover_allowed':False,
            'production_modified':False,
            'beam_modified':False,
        })
        print(json.dumps({
            'status':'PASS_C1_CLEAN_STAGING_FULL_IMPORT_COMMITTED',
            'database':DB,
            'committed_inactive_inserts':{'users':9,'groups':4,'menus':11},
            'committed_relationships':{'memberships':4,'view_only_grants':19},
            'crud_permissions_added':0,
            'effective_new_access':False,
            'independent_post_commit_verification':True,
            'private_receipt':str(receipt),
            'production_modified':False,
            'beam_modified':False,
            'cutover_allowed':False,
        },indent=2))
        return 0
    except BaseException as exc:
        print(json.dumps({
            'status':'FAILED_AFTER_COMMIT_REVIEW_REQUIRED' if committed else 'FAILED_CLOSED_ROLLED_BACK',
            'database':DB,
            'error_type':type(exc).__name__,
            'reason':str(exc) if isinstance(exc,RuntimeError) else 'detail_suppressed',
            'commit_occurred':committed,
            'do_not_rerun_until_verified':committed,
        },indent=2))
        return 1


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--commit-clean-test', required=True, action='store_true')
    parser.add_argument('--pg-host', default='127.0.0.1')
    parser.add_argument('--pg-port', type=int, default=5433)
    parser.add_argument('--pg-user', default='postgres')
    args = parser.parse_args()
    try:
        return run(args)
    except BaseException as exc:
        print(json.dumps({'status':'FAILED_CLOSED_BEFORE_TRANSACTION',
                          'error_type':type(exc).__name__,
                          'reason':str(exc) if isinstance(exc,RuntimeError) else 'detail_suppressed',
                          'commit_occurred':False},indent=2))
        return 1

if __name__ == '__main__':
    sys.exit(main())
