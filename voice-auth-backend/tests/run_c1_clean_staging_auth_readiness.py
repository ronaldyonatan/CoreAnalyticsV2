#!/usr/bin/env python3
"""READ ONLY: inspect clean C1 import and native Group Management readiness.

Does not create login, issue token, change grants, or enable an app route.
Fixed local PostgreSQL target coreanalytics_c1_migration_test.
"""
from __future__ import annotations

import argparse
from getpass import getpass
import hashlib
import json
from pathlib import Path
import sys

DB = 'coreanalytics_c1_migration_test'
RECEIPT = Path('c1_private_review/c1_clean_staging_full_import_receipt.json')
EXPECTED = {'user_account': 9, 'user_group': 4, 'menu': 11,
            'user_group_member': 4, 'group_menu_access': 19}
TABLE_NAMES = ('activity_event', 'e7a2_voice_profile_candidate',
    'e7a2_voice_sample_candidate', 'group_menu_access', 'login_event', 'menu',
    'password_reset_token', 'user_account', 'user_group', 'user_group_member',
    'user_session', 'voice_auth_event', 'voice_profile', 'voice_sample')


def require(condition, reason):
    if not condition:
        raise RuntimeError(reason)


def digest_pairs(pairs):
    payload = '\n'.join(':'.join(p) for p in sorted(pairs)).encode('utf-8')
    return hashlib.sha256(payload).hexdigest()


def receipt_read():
    require(RECEIPT.is_file() and not RECEIPT.is_symlink(), 'private_receipt_missing_or_symlink')
    require((RECEIPT.stat().st_mode & 0o077) == 0, 'private_receipt_permissions_unsafe')
    require((RECEIPT.parent.stat().st_mode & 0o077) == 0, 'private_folder_permissions_unsafe')
    data = json.loads(RECEIPT.read_text(encoding='utf-8'))
    require(data.get('kind') == 'C1_CLEAN_TEST_BEAM_INITIAL_IDENTITY_IMPORT' and
            data.get('database') == DB and
            data.get('status') == 'COMMITTED_AND_INDEPENDENTLY_VERIFIED',
            'receipt_identity_mismatch')
    require(data.get('cutover_allowed') is False and
            data.get('password_hashes_copied') == 0 and
            data.get('crud_permissions_added') == 0,
            'receipt_safety_mismatch')
    return data


def uuid_set(c, name, col):
    return sorted(str(r['id']) for r in c.execute(
        'SELECT '+col+'::text AS id FROM ca_identity."'+name+'"'))


def audit(c, receipt):
    from psycopg.rows import dict_row  # noqa
    require(c.execute('SELECT current_database() AS db').fetchone()['db'] == DB, 'database_mismatch')
    require(c.execute('SHOW transaction_read_only').fetchone()['transaction_read_only'] == 'on',
            'read_only_transaction_not_enforced')
    actual_tables = sorted(r['table_name'] for r in c.execute('''
        SELECT table_name FROM information_schema.tables
        WHERE table_schema='ca_identity' AND table_type='BASE TABLE' '''))
    require(actual_tables == sorted(TABLE_NAMES), 'schema_tables_changed')
    counts = {t: int(c.execute('SELECT count(*) AS n FROM ca_identity."'+t+'"').fetchone()['n'])
              for t in TABLE_NAMES}
    require(all(counts[t] == EXPECTED.get(t, 0) for t in TABLE_NAMES), 'unexpected_staging_counts')
    for t, col, name in (('user_account','user_id','users'),
                         ('user_group','group_id','groups'),('menu','menu_id','menus')):
        expected = receipt.get('imported_identity_uuids', {}).get(name)
        require(isinstance(expected,list) and len(expected) == EXPECTED[t] and
                uuid_set(c,t,col) == sorted(expected), 'receipt_uuid_set_mismatch_'+name)
    members = {(str(r['user_id']), str(r['group_id'])) for r in c.execute(
        'SELECT user_id,group_id FROM ca_identity.user_group_member')}
    grants = {(str(r['group_id']), str(r['menu_id'])) for r in c.execute(
        'SELECT group_id,menu_id FROM ca_identity.group_menu_access')}
    require(len(members) == 4 and len(grants) == 19, 'relationship_duplicate_or_missing')
    require(digest_pairs(members) == receipt.get('membership_set_sha256'), 'receipt_membership_mismatch')
    require(digest_pairs(grants) == receipt.get('menu_visibility_set_sha256'), 'receipt_visibility_mismatch')
    safe = c.execute('''SELECT
        (SELECT count(*) FROM ca_identity.user_account WHERE is_active OR is_locked OR password_hash IS NOT NULL) AS unsafe_users,
        (SELECT count(*) FROM ca_identity.user_group WHERE is_active) AS active_groups,
        (SELECT count(*) FROM ca_identity.menu WHERE is_active) AS active_menus,
        (SELECT count(*) FROM ca_identity.group_menu_access
          WHERE NOT can_view OR can_create OR can_edit OR can_delete) AS unsafe_grants,
        (SELECT count(*) FROM ca_identity.user_session) AS sessions''').fetchone()
    require(all(int(v) == 0 for v in safe.values()), 'inactive_import_security_invariant_broken')
    triggers = list(c.execute('''SELECT c.relname AS table_name,t.tgname AS trigger_name,
        pg_get_triggerdef(t.oid) AS definition
        FROM pg_trigger t JOIN pg_class c ON c.oid=t.tgrelid
        JOIN pg_namespace ns ON ns.oid=c.relnamespace
        WHERE ns.nspname='ca_identity' AND NOT t.tgisinternal
        AND c.relname IN ('user_group','user_group_member','group_menu_access','menu')'''))
    expected_triggers = {(table, name) for table in ('user_group','user_group_member','group_menu_access','menu')
                          for name in ('trg_c1_auth_write_barrier','trg_c1_auth_truncate_barrier')}
    found_triggers = {(r['table_name'],r['trigger_name']) for r in triggers}
    require(expected_triggers <= found_triggers, 'authorization_barrier_triggers_missing')
    for r in triggers:
        if (r['table_name'],r['trigger_name']) in expected_triggers:
            require('fn_c1_authorization_barrier' in r['definition'], 'barrier_trigger_definition_changed')
    menu_codes = {r['menu_code'] for r in c.execute('SELECT menu_code FROM ca_identity.menu')}
    has_group_menu = 'GROUP_MANAGEMENT' in menu_codes
    roles = list(c.execute('''SELECT rolname, rolcanlogin, rolsuper, rolbypassrls
                             FROM pg_roles WHERE rolname IN
                             ('coreanalytics_app','coreanalytics_migrator')'''))
    role_map = {r['rolname']: r for r in roles}
    roles_detail = {}
    for role in ('coreanalytics_app','coreanalytics_migrator'):
        row = role_map.get(role)
        if row:
            roles_detail[role] = {
                'exists':True, 'can_login':bool(row['rolcanlogin']),
                'superuser':bool(row['rolsuper']), 'bypass_rls':bool(row['rolbypassrls']),
                'schema_usage':bool(c.execute("SELECT has_schema_privilege(%s,'ca_identity','USAGE') AS yes",(role,)).fetchone()['yes']),
                'user_account_select':bool(c.execute("SELECT has_table_privilege(%s,'ca_identity.user_account','SELECT') AS yes",(role,)).fetchone()['yes']),
                'group_write':any(bool(c.execute(
                    'SELECT has_table_privilege(%s,%s,%s) AS yes',
                    (role,'ca_identity.'+table, privilege)).fetchone()['yes'])
                    for table in ('user_group','user_group_member','group_menu_access')
                    for privilege in ('INSERT','UPDATE','DELETE')),
            }
        else:
            roles_detail[role] = {'exists': False}
    return {
        'status':'PASS_C1_CLEAN_STAGING_AUTH_READINESS_AUDIT',
        'database':DB,
        'import_counts':{'users':9,'groups':4,'menus':11,'memberships':4,'view_only_grants':19},
        'receipt_identity_sets_verified':True,
        'receipt_relationship_fingerprints_verified':True,
        'all_imported_identities_inactive':True,
        'imported_password_hashes':0,
        'existing_sessions':0,
        'unsafe_crud_grants':0,
        'authorization_barrier_triggers_verified':8,
        'group_management_menu_exists':has_group_menu,
        'role_capabilities':roles_detail,
        'native_login_possible_for_imported_users':False,
        'native_group_write_possible_for_imported_users':False,
        'bootstrap_status':'BLOCKED_REQUIRES_DEDICATED_TEST_ACTOR_AND_EXPLICIT_AUTHORIZATION',
        'group_candidate_adapter_requires_retargeting':True,
        'group_candidate_adapter_currently_hardcodes':'coreanalytics_c1_test',
        'cutover_allowed':False,
        'database_writes':False,
    }


def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--execute-read-only',action='store_true',required=True)
    parser.add_argument('--pg-host',default='127.0.0.1')
    parser.add_argument('--pg-port',type=int,default=5433)
    parser.add_argument('--pg-user',default='postgres')
    args=parser.parse_args()
    try:
        require(args.pg_host == '127.0.0.1' and args.pg_port == 5433 and
                args.pg_user == 'postgres','local_clean_staging_only')
        receipt=receipt_read()
        import psycopg
        from psycopg.rows import dict_row
        password=getpass('PostgreSQL CLEAN STAGING read-only audit password: ')
        with psycopg.connect(host=args.pg_host,port=args.pg_port,user=args.pg_user,
             password=password,dbname=DB,connect_timeout=8,row_factory=dict_row,
             options='-c default_transaction_read_only=on -c statement_timeout=30000') as c:
            c.execute('SET TRANSACTION READ ONLY')
            result=audit(c,receipt)
        print(json.dumps(result,indent=2,sort_keys=True))
        return 0
    except Exception as exc:
        print(json.dumps({'status':'FAILED_CLOSED','error_type':type(exc).__name__,
                          'reason':str(exc) if isinstance(exc,RuntimeError) else 'detail_suppressed',
                          'database_writes':False},indent=2))
        return 1

if __name__=='__main__':
    sys.exit(main())
