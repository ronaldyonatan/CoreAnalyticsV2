#!/usr/bin/env python3
"""Explicit, narrowly scoped C1 TEST-only COMMIT of 19 DISABLED base records.

Requires the already-passed rollback rehearsal, existing DENY_ALL_WRITES
policy reports, a fresh BEAM snapshot, strict C1 PostgreSQL identity checks,
and interactive human confirmation. Does not migrate memberships/RBAC,
update existing records, modify BEAM, or access production DBs.

A COMMIT is not automatically reversible: store the private receipt and
perform separately reviewed compensation if ever needed.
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

from tests import run_c1_safe_staging_executor as rehearsal
from tests import run_c1_beam_pg_reconciliation as base

DB = rehearsal.DB
DIR = Path(rehearsal.PRIV_DIR)
CONFIRMATION = 'COMMIT 19 INACTIVE C1 TEST'
LOCK_TABLES = (
    'user_account', 'user_group', 'menu',
    'user_group_member', 'group_menu_access',
)


def require(test, error):
    if not test:
        raise RuntimeError(error)


def write_private_receipt(data):
    """Write atomically in already-private C1 directory; no passwords/names."""
    receipt = DIR / 'c1_base_import_commit_receipt.json'
    require(not receipt.is_symlink(), 'receipt_symlink_not_allowed')
    require(not receipt.exists(), 'receipt_already_exists_check_previous_commit')
    fd, temporary = tempfile.mkstemp(prefix='.c1_base_import_', suffix='.tmp', dir=DIR)
    try:
        os.fchmod(fd, 0o600)
        with os.fdopen(fd, 'w', encoding='utf-8') as handle:
            json.dump(data, handle, indent=2, sort_keys=True)
            handle.write('\n')
            handle.flush()
            os.fsync(handle.fileno())
        os.replace(temporary, receipt)
    finally:
        if os.path.exists(temporary):
            os.unlink(temporary)
    return receipt


def snapshot(conn):
    out = {}
    for table in base.TABLES:
        out[table] = list(conn.execute('SELECT * FROM ca_identity.' + table).fetchall())
        require(len(out[table]) <= base.MAX_ENTITIES, 'unexpected_target_size')
    return out


def verify_after(conn, old, inserted):
    """Check both imported IDs and that all pre-existing base rows are unchanged."""
    result = {}
    for entity, table, id_column in (
        ('users', 'user_account', 'user_id'),
        ('groups', 'user_group', 'group_id'),
        ('menus', 'menu', 'menu_id'),
    ):
        ids = inserted[entity]
        rows = list(conn.execute(
            'SELECT ' + id_column + ',is_active FROM ca_identity.' + table +
            ' WHERE ' + id_column + ' = ANY(%s::uuid[])', (ids,)
        ).fetchall())
        require(len(rows) == len(ids), 'imported_rows_missing_' + entity)
        require({base.uuid_text(r[id_column], id_column) for r in rows} == set(ids),
                'imported_ids_mismatch_' + entity)
        require(all(r['is_active'] is False for r in rows), 'imported_row_active_' + entity)
        result[entity] = len(rows)
    for table in base.TABLES:
        current = list(conn.execute('SELECT * FROM ca_identity.' + table).fetchall())
        expected_add = {'user_account':5, 'user_group':3, 'menu':11}.get(table, 0)
        require(len(current) == len(old[table]) + expected_add,
                'post_commit_count_changed_' + table)
        if table in ('user_account', 'user_group', 'menu'):
            idcol = {'user_account':'user_id','user_group':'group_id','menu':'menu_id'}[table]
            old_by_id = {base.uuid_text(row[idcol], idcol): row for row in old[table]}
            existing = {base.uuid_text(row[idcol], idcol): row for row in current
                        if base.uuid_text(row[idcol], idcol) in old_by_id}
            require(existing == old_by_id, 'existing_row_modified_' + table)
        else:
            # Script never issues DML against relationship tables. Verify their
            # cardinality; locks protect them from concurrent writers until COMMIT.
            require(len(current) == len(old[table]), 'relationship_or_permission_modified_' + table)
    return result


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--commit-c1-test', action='store_true', required=True)
    parser.add_argument('--pg-host', default='127.0.0.1')
    parser.add_argument('--pg-port', type=int, default=5433)
    parser.add_argument('--pg-user', default='postgres')
    args = parser.parse_args()
    transaction_committed = False
    try:
        require(args.pg_host == '127.0.0.1' and args.pg_port == 5433,
                'local_c1_test_only')
        require(args.pg_user == 'postgres', 'dedicated_test_admin_only')
        baseline, cases = rehearsal.protected_baseline(DIR)
        require(not (DIR / 'c1_base_import_commit_receipt.json').exists(),
                'commit_receipt_exists_refuse_repeat')

        from app.clients.core_api_client import CoreApiClient
        print('STEP 1/5: fresh BEAM READ and protected C1 baseline')
        source = base.source_snapshot(CoreApiClient())

        import psycopg
        from psycopg.rows import dict_row
        pw = getpass('PostgreSQL C1 TEST admin password: ')
        print('STEP 2/5: exclusive C1 TEST transaction and fresh reconciliation')
        with psycopg.connect(
            host=args.pg_host, port=args.pg_port, user=args.pg_user,
            password=pw, dbname=DB, connect_timeout=8,
            row_factory=dict_row,
            options='-c statement_timeout=30000 -c lock_timeout=5000',
        ) as conn:
            try:
                conn.execute('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ')
                # Acquire locks BEFORE the first read to avoid a stale
                # REPEATABLE READ snapshot while waiting on other transactions.
                conn.execute('LOCK TABLE ' + ', '.join('ca_identity.' + name for name in LOCK_TABLES)
                             + ' IN SHARE ROW EXCLUSIVE MODE')
                check = conn.execute('''SELECT current_database() AS db,
                           current_setting('transaction_read_only') AS ro''').fetchone()
                require(check['db'] == DB and check['ro'] == 'off', 'db_identity_or_readonly')
                before = snapshot(conn)
                rehearsal.validate_source_target(source, before, cases, baseline)
                items = rehearsal.candidates(source, before)
                ids = {
                    'users': [base.uuid_text(r['user_id'], 'user_id') for r in items['users']],
                    'groups': [base.uuid_text(r['group_id'], 'group_id') for r in items['groups']],
                    'menus': [base.uuid_text(r['menu_id'], 'menu_id') for r in items['menus']],
                }
                require({key: len(value) for key, value in ids.items()} == rehearsal.EXPECTED,
                        'not_exactly_19_candidates')
                print('STEP 3/5: inspect only 19 inactive INSERTs; existing rows and RBAC immutable')
                # Reuse exact SQL proven by the rollback-only rehearsal.
                simulated = rehearsal.simulate(conn, source, before)
                require(simulated == rehearsal.EXPECTED, 'insert_verification_failed')
                print('Target:', DB, '| inactive users=5, groups=3, menus=11 | membership=0 | permission=0')
                print('BEAM sequential reads are not an atomic cross-database snapshot.')
                answer = input('Type exactly ' + repr(CONFIRMATION) + ' to COMMIT C1 TEST only: ').strip()
                require(answer == CONFIRMATION, 'operator_did_not_authorize_test_commit')
                print('STEP 4/5: COMMIT C1 TEST transaction')
                conn.commit()
                transaction_committed = True
            except BaseException:
                if not transaction_committed:
                    conn.rollback()
                raise

        print('STEP 5/5: independent read-only connection verifies COMMITTED data')
        with psycopg.connect(
            host=args.pg_host, port=args.pg_port, user=args.pg_user,
            password=pw, dbname=DB, connect_timeout=8, row_factory=dict_row,
            options='-c default_transaction_read_only=on -c statement_timeout=30000',
        ) as verify:
            verify.execute('SET TRANSACTION READ ONLY')
            confirmed = verify_after(verify, before, ids)

        receipt = write_private_receipt({
            'kind': 'C1_TEST_INACTIVE_BASE_IMPORT',
            'status': 'COMMITTED_AND_INDEPENDENTLY_VERIFIED',
            'database': DB,
            'completed_utc': datetime.now(timezone.utc).isoformat(),
            'counts': confirmed,
            'imported_uuids': ids,
            'existing_records_updated': 0,
            'memberships_added': 0,
            'menu_visibility_added': 0,
            'crud_grants_added': 0,
            'production_cutover': False,
            'beam_modified': False,
            'legacy_policy_gate': 'DENY_ALL_WRITES',
            'scope': 'separate_explicit_test_only_import_authorization',
        })
        print(json.dumps({
            'status': 'PASS_C1_TEST_BASE_IMPORT_COMMITTED',
            'database': DB,
            'committed_inactive_inserts': confirmed,
            'existing_records_updated': 0,
            'membership_imported': 0,
            'menu_visibility_imported': 0,
            'permission_write_granted': False,
            'independent_post_commit_verification': True,
            'private_receipt': str(receipt),
            'production_modified': False,
        }, indent=2))
        return 0
    except BaseException as ex:
        # A failure AFTER COMMIT needs review; NEVER claim rollback at that point.
        print(json.dumps({
            'status': 'FAILED_AFTER_COMMIT_REVIEW_REQUIRED' if transaction_committed else 'FAILED_CLOSED_ROLLED_BACK',
            'error_type': type(ex).__name__,
            'detail_suppressed': True,
            'database': DB,
            'commit_occurred': transaction_committed,
        }))
        return 1


if __name__ == '__main__':
    sys.exit(main())
