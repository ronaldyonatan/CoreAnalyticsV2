"""C1 clean-staging bootstrap fixture rehearsal ONLY; always ROLLBACK.

This checks fixture feasibility, not runtime authentication or native Group Management.
No SQL grants, roles, production connections, password/session issuance or COMMIT.
"""
from __future__ import annotations

import argparse
import getpass
import json
import secrets
import sys
from uuid import uuid4

TARGET = 'coreanalytics_c1_migration_test'
HOSTS = {'127.0.0.1', 'localhost', '::1'}
EXPECTED = {
    'user_account': 9, 'user_group': 4, 'menu': 11,
    'user_group_member': 4, 'group_menu_access': 19,
}
ALL_TABLES = (
    'activity_event', 'e7a2_voice_profile_candidate',
    'e7a2_voice_sample_candidate', 'group_menu_access', 'login_event',
    'menu', 'password_reset_token', 'user_account', 'user_group',
    'user_group_member', 'user_session', 'voice_auth_event',
    'voice_profile', 'voice_sample',
)


def guard(ok, code):
    if not ok:
        raise RuntimeError(code)


def snapshot(conn):
    with conn.cursor() as cur:
        return {t: cur.execute(f'SELECT count(*) FROM ca_identity.{t}').fetchone()[0]
                for t in ALL_TABLES}


def main():
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument('--simulate-rollback', action='store_true', required=True)
    ap.add_argument('--pg-host', default='127.0.0.1')
    ap.add_argument('--pg-port', type=int, default=5433)
    ap.add_argument('--pg-user', default='postgres')
    a = ap.parse_args()
    guard(a.pg_host in HOSTS, 'LOCAL_HOST_REQUIRED')
    guard(a.pg_port == 5433, 'LOCAL_TEST_PORT_REQUIRED')
    guard(a.pg_user == 'postgres', 'ADMIN_ONLY_FOR_BOOTSTRAP_REHEARSAL')
    import psycopg
    from psycopg import sql
    password = getpass.getpass('C1 CLEAN STAGING administrator password: ')
    params = dict(host=a.pg_host, port=a.pg_port, user=a.pg_user,
                  password=password, dbname=TARGET, connect_timeout=5,
                  options='-c statement_timeout=15000 -c lock_timeout=3000')
    print('STEP 1/3: validate clean staging and baseline counts')
    with psycopg.connect(**params) as conn:
        try:
            with conn.cursor() as cur:
                cur.execute('SELECT current_database(), current_setting(\'transaction_read_only\')')
                db, readonly = cur.fetchone()
                guard(db == TARGET and readonly == 'off', 'WRONG_DATABASE_OR_READONLY')
                cur.execute('SET LOCAL lock_timeout = \'3s\'')
                cur.execute('SET LOCAL statement_timeout = \'15s\'')
                # Hold locks until ROLLBACK to prevent concurrent data changes to fixture tables.
                cur.execute('LOCK TABLE ca_identity.user_account, ca_identity.user_group, '
                            'ca_identity.user_group_member, ca_identity.group_menu_access, '
                            'ca_identity.menu IN SHARE ROW EXCLUSIVE MODE')
                baseline = snapshot(conn)
                guard(all(baseline[t] == n for t, n in EXPECTED.items()),
                      'EXPECTED_47_IMPORT_ROWS_NOT_PRESENT')
                guard(all(baseline[t] == 0 for t in ALL_TABLES if t not in EXPECTED),
                      'UNEXPECTED_EXTRA_ROWS_IN_STAGING')
                cur.execute("SELECT count(*) FROM ca_identity.menu WHERE menu_code='GROUP_MANAGEMENT' AND NOT is_active")
                guard(cur.fetchone()[0] == 1, 'GROUP_MANAGEMENT_NOT_UNIQUELY_INACTIVE')
                cur.execute('''SELECT count(*) FROM ca_identity.user_account WHERE is_active OR password_hash IS NOT NULL''')
                guard(cur.fetchone()[0] == 0, 'IMPORTED_ACCOUNT_ACTIVATION_DETECTED')
                cur.execute('''SELECT count(*) FROM ca_identity.user_group WHERE is_active''')
                guard(cur.fetchone()[0] == 0, 'IMPORTED_GROUP_ACTIVATION_DETECTED')
                cur.execute('''SELECT count(*) FROM ca_identity.menu WHERE is_active''')
                guard(cur.fetchone()[0] == 0, 'IMPORTED_MENU_ACTIVATION_DETECTED')
                cur.execute('''SELECT count(*) FROM ca_identity.group_menu_access
                               WHERE can_create OR can_edit OR can_delete''')
                guard(cur.fetchone()[0] == 0, 'UNSAFE_EXISTING_CRUD_DETECTED')
                cur.execute('''SELECT count(*) FROM pg_trigger t
                  JOIN pg_class c ON t.tgrelid=c.oid JOIN pg_namespace n ON c.relnamespace=n.oid
                  WHERE n.nspname='ca_identity' AND NOT t.tgisinternal AND t.tgenabled <> 'D'
                    AND t.tgname LIKE 'trg_c1_auth_%' ''')
                guard(cur.fetchone()[0] == 8, 'BARRIER_TRIGGERS_NOT_EIGHT_ENABLED')
                print('STEP 2/3: ephemeral actor/group/edit grant; test SQL predicate only')
                nonce = secrets.token_hex(8)
                user_id, group_id = str(uuid4()), str(uuid4())
                cur.execute('''INSERT INTO ca_identity.user_account
                  (user_id, username, display_name, is_active)
                  VALUES (%s::uuid, %s, %s, TRUE)''',
                  (user_id, 'c1_bootstrap_rehearsal_' + nonce, 'C1 Bootstrap Rehearsal'))
                cur.execute('''INSERT INTO ca_identity.user_group
                  (group_id, group_code, group_name, description, is_active)
                  VALUES (%s::uuid, %s, %s, %s, TRUE)''',
                  (group_id, 'C1_BOOT_' + nonce, 'C1 Bootstrap Rehearsal', 'ROLLBACK ONLY'))
                cur.execute('''INSERT INTO ca_identity.user_group_member (user_id, group_id)
                  VALUES (%s::uuid, %s::uuid)''', (user_id, group_id))
                cur.execute("UPDATE ca_identity.menu SET is_active=TRUE WHERE menu_code='GROUP_MANAGEMENT' RETURNING menu_id")
                menu_id = str(cur.fetchone()[0])
                cur.execute('''INSERT INTO ca_identity.group_menu_access
                  (group_id, menu_id, can_view, can_create, can_edit, can_delete)
                  VALUES (%s::uuid, %s::uuid, TRUE, FALSE, TRUE, FALSE)''',
                  (group_id, menu_id))
                cur.execute('''SELECT EXISTS (
                  SELECT 1 FROM ca_identity.user_account u
                  JOIN ca_identity.user_group_member ug ON ug.user_id=u.user_id
                  JOIN ca_identity.user_group g ON g.group_id=ug.group_id
                  JOIN ca_identity.group_menu_access gm ON gm.group_id=g.group_id
                  JOIN ca_identity.menu m ON m.menu_id=gm.menu_id
                  WHERE u.user_id=%s::uuid AND u.is_active AND NOT u.is_locked
                    AND g.is_active AND m.is_active AND m.menu_code='GROUP_MANAGEMENT'
                    AND gm.can_view AND gm.can_edit AND NOT gm.can_create AND NOT gm.can_delete
                )''', (user_id,))
                guard(cur.fetchone()[0] is True, 'EPHEMERAL_EDIT_PREDICATE_FAILED')
                during = snapshot(conn)
                guard(during['user_account'] == 10 and during['user_group'] == 5 and
                      during['user_group_member'] == 5 and during['group_menu_access'] == 20,
                      'EPHEMERAL_FIXTURE_COUNTS_WRONG')
        finally:
            # A normal exit from a psycopg connection context would COMMIT.
            # Explicitly rollback even if any assertion/SQL operation fails.
            conn.rollback()
    print('STEP 3/3: independent READ ONLY connection verifies all baseline counts')
    with psycopg.connect(**params) as verify:
        with verify.cursor() as cur:
            cur.execute('SET TRANSACTION READ ONLY')
            after = snapshot(verify)
            guard(after == baseline, 'ROLLBACK_INDEPENDENT_COUNTS_MISMATCH')
            cur.execute('''SELECT count(*) FROM ca_identity.menu
              WHERE menu_code='GROUP_MANAGEMENT' AND NOT is_active''')
            guard(cur.fetchone()[0] == 1, 'MENU_STILL_ACTIVE_AFTER_ROLLBACK')
            cur.execute("SELECT count(*) FROM ca_identity.user_account WHERE username LIKE 'c1_bootstrap_rehearsal_%'")
            guard(cur.fetchone()[0] == 0, 'FIXTURE_USER_PERSISTED')
            cur.execute("SELECT count(*) FROM ca_identity.user_group WHERE group_code LIKE 'C1_BOOT_%'")
            guard(cur.fetchone()[0] == 0, 'FIXTURE_GROUP_PERSISTED')
            verify.rollback()
    print(json.dumps({
        'status': 'PASS_C1_BOOTSTRAP_SQL_FIXTURE_ROLLBACK',
        'database': TARGET,
        'existing_import_rows_unchanged': True,
        'temporary_actor_and_group_rolled_back': True,
        'temporary_menu_activation_rolled_back': True,
        'temporary_can_edit_rolled_back': True,
        'runtime_login_tested': False,
        'native_five_operations_tested': False,
        'sql_runtime_role_granted': False,
        'independent_rollback_verified': True,
        'no_migration_committed': True,
        'production_modified': False,
    }, indent=2))


if __name__ == '__main__':
    try:
        main()
    except Exception as exc:
        print(json.dumps({'status': 'FAILED_CLOSED', 'error_type': type(exc).__name__,
                          'reason': str(exc) if isinstance(exc, RuntimeError) else 'SQL_OR_CONNECTION_ERROR',
                          'no_commit_path': True}))
        sys.exit(1)
