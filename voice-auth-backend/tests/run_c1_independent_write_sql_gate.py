"""Independent PostgreSQL LOGIN + restricted SQL WRITE rollback gate.

ONLY local port 5433, database coreanalytics_c1_migration_test.
Creates and commits a randomly named temporary LOGIN role and narrowly scoped
GRANTs; performs INSERT/UPDATE in a separate real login and ROLLBACKs; then
DROP OWNED/DROP ROLE. No permanent user/group/menu mutations are intended.
A hard process kill could leave the temporary role; inspect the role prefix.
This does NOT test HTTP, native adapter write methods or a persistent app role.
"""
from __future__ import annotations

import argparse
import getpass
import json
import secrets
import sys
from contextlib import suppress

DB = 'coreanalytics_c1_migration_test'
PREFIX = 'c1iw_'
EXPECTED = {
    'user_account': 9, 'user_group': 4, 'menu': 11,
    'user_group_member': 4, 'group_menu_access': 19,
    'user_session': 0,
}


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--host', default='127.0.0.1')
    parser.add_argument('--port', type=int, default=5433)
    parser.add_argument('--user', default='postgres')
    parser.add_argument('--rollback-only', action='store_true')
    args = parser.parse_args()
    if not args.rollback_only or args.host != '127.0.0.1' or args.port != 5433 or args.user != 'postgres':
        parser.error('Requires --rollback-only --host 127.0.0.1 --port 5433 --user postgres')

    import psycopg
    from psycopg import sql
    from psycopg.rows import dict_row

    secret = getpass.getpass('PostgreSQL CLEAN STAGING admin password: ')
    role = PREFIX + secrets.token_hex(8)
    role_password = secrets.token_urlsafe(36)
    group_code = 'C1_IW_' + secrets.token_hex(8).upper()
    created_role = False
    cleanup_verified = False
    write_verified = False
    error = None

    def counts(conn):
        return {t: conn.execute(sql.SQL('SELECT count(*) AS n FROM ca_identity.{}').format(sql.Identifier(t))).fetchone()['n'] for t in EXPECTED}

    admin = psycopg.connect(host=args.host, port=args.port, user=args.user, password=secret,
                            dbname=DB, connect_timeout=5, row_factory=dict_row)
    try:
        ident = admin.execute('SELECT current_database() AS db, current_user AS role').fetchone()
        if ident != {'db': DB, 'role': args.user}:
            raise RuntimeError('STOP_WRONG_DATABASE_OR_ROLE')
        if not admin.execute('SELECT rolsuper FROM pg_roles WHERE rolname=current_user').fetchone()['rolsuper']:
            raise RuntimeError('STOP_ADMIN_NOT_SUPERUSER')
        baseline = counts(admin)
        if baseline != EXPECTED:
            raise RuntimeError('STOP_BASELINE_CHANGED:' + json.dumps(baseline))
        if admin.execute("SELECT count(*) AS n FROM ca_identity.user_account WHERE is_active OR password_hash IS NOT NULL").fetchone()['n']:
            raise RuntimeError('STOP_IMPORTED_USER_STATE_CHANGED')
        if admin.execute("SELECT count(*) AS n FROM ca_identity.group_menu_access WHERE can_create OR can_edit OR can_delete").fetchone()['n']:
            raise RuntimeError('STOP_PERMISSION_BASELINE_CHANGED')
        if admin.execute("SELECT is_active FROM ca_identity.menu WHERE menu_code='GROUP_MANAGEMENT'").fetchone()['is_active'] is not False:
            raise RuntimeError('STOP_GROUP_MENU_ACTIVE')
        admin.rollback()
        print('PASS: exact local staging target and baseline')

        # PostgreSQL roles are cluster-global. Commit is required before a distinct
        # connection can authenticate with this role. It is removed in finally.
        admin.execute(sql.SQL('CREATE ROLE {} LOGIN PASSWORD {} NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOINHERIT').format(
            sql.Identifier(role), sql.Literal(role_password)))
        admin.execute(sql.SQL('GRANT USAGE ON SCHEMA ca_identity TO {}').format(sql.Identifier(role)))
        admin.execute(sql.SQL('GRANT SELECT, INSERT, UPDATE ON ca_identity.user_group TO {}').format(sql.Identifier(role)))
        admin.commit()
        created_role = True
        print('PASS: short-lived, restricted LOGIN role created (cleanup required)')

        # This is an actual new PostgreSQL LOGIN, not SET ROLE or patched connection.
        with psycopg.connect(host=args.host, port=args.port, user=role, password=role_password,
                             dbname=DB, connect_timeout=5, row_factory=dict_row) as test:
            try:
                test.execute("SET LOCAL statement_timeout='10000ms'")
                test.execute("SET LOCAL lock_timeout='3000ms'")
                who = test.execute('SELECT current_database() AS db, current_user AS role, session_user AS session_role').fetchone()
                assert who == {'db': DB, 'role': role, 'session_role': role}, 'INDEPENDENT_ROLE_MISMATCH'
                assert not test.execute('SELECT rolsuper FROM pg_roles WHERE rolname=current_user').fetchone()['rolsuper']
                assert not test.execute("SELECT has_table_privilege(current_user, 'ca_identity.user_account', 'UPDATE') AS b").fetchone()['b']
                assert not test.execute("SELECT has_table_privilege(current_user, 'ca_identity.menu', 'UPDATE') AS b").fetchone()['b']
                assert not test.execute("SELECT has_table_privilege(current_user, 'ca_identity.user_group', 'DELETE') AS b").fetchone()['b']
                new_id = test.execute('''INSERT INTO ca_identity.user_group(group_code,group_name,description,is_active)
                  VALUES (%s,%s,%s,TRUE) RETURNING group_id::text AS id''',
                  (group_code, 'Independent WRITE temporary group', 'ROLLBACK-ONLY TEST')).fetchone()['id']
                changed = test.execute('''UPDATE ca_identity.user_group SET group_name=%s
                  WHERE group_id=%s::uuid RETURNING group_name''', ('Independent WRITE updated', new_id)).fetchone()
                assert changed['group_name'] == 'Independent WRITE updated'
                write_verified = True
                print('PASS: independent LOGIN + restricted SQL INSERT/UPDATE inside transaction')
            finally:
                test.rollback()
                print('PASS: independent WRITE transaction ROLLBACK')

    except Exception as exc:
        error = exc
    finally:
        # Clean up grants in the SAME database, then drop the global temp role.
        # Even when the trial fails, always attempt cleanup.
        if created_role:
            try:
                admin.rollback()
                admin.execute(sql.SQL('DROP OWNED BY {}').format(sql.Identifier(role)))
                admin.execute(sql.SQL('DROP ROLE {}').format(sql.Identifier(role)))
                admin.commit()
                cleanup_verified = admin.execute('SELECT count(*) AS n FROM pg_roles WHERE rolname=%s', (role,)).fetchone()['n'] == 0
                admin.rollback()
                print('PASS: temporary role and grants removed' if cleanup_verified else 'FAIL: temporary role still exists')
            except Exception as cleanup_error:
                admin.rollback()
                print('CRITICAL_CLEANUP_FAILURE: role=' + role + ' error=' + str(cleanup_error), file=sys.stderr)
                if error is None:
                    error = cleanup_error
        try:
            after = counts(admin)
            row = admin.execute('SELECT count(*) AS n FROM ca_identity.user_group WHERE group_code=%s', (group_code,)).fetchone()
            baseline_unchanged = after == EXPECTED and row['n'] == 0
            admin.rollback()
            print('PASS: committed staging baseline unchanged' if baseline_unchanged else 'FAIL: staging baseline changed')
        except Exception as check_error:
            baseline_unchanged = False
            if error is None:
                error = check_error
        admin.close()

    ok = error is None and write_verified and cleanup_verified and baseline_unchanged
    print(json.dumps({
        'status': 'PASS_C1_INDEPENDENT_SQL_WRITE_ROLLBACK' if ok else 'FAIL_C1_INDEPENDENT_SQL_WRITE',
        'database': DB, 'independent_login_write_tested': write_verified,
        'native_adapter_write_tested_in_this_run': False,
        'real_http_login_tested': False,
        'temporary_role_removed': cleanup_verified,
        'staging_baseline_unchanged': baseline_unchanged,
        'production_modified': False, 'beam_modified': False,
        'cutover_allowed': False,
        'cleanup_role_name_if_needed': None if cleanup_verified else role,
        'error_type': type(error).__name__ if error else None,
        'error_message': str(error) if error else None,
    }, indent=2))
    return 0 if ok else 1


if __name__ == '__main__':
    sys.exit(main())
