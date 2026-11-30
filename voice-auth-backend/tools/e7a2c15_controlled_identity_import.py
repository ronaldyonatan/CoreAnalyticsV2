"""E7-A2C15: test-only BEAM voice-owner identity import, fail closed.

Default is read-only. --execute requires interactive exact confirmation.
No credentials, identity values, or biometric payloads are printed or saved.
"""
from __future__ import annotations

import argparse
import contextlib
import getpass
import io
import os
import sys
from collections import Counter
from uuid import UUID

from tools.e7a2c14_identity_reconcile_preflight import (
    DATABASE, LOGIN, MIGRATOR, report, user_fields, value,
)

EXPECTED_OWNERS = 3
EXPECTED_PG_USERS = 2
EXPECTED_EXISTING = 1
EXPECTED_NEW = 2
CONFIRMATION = 'IMPORT 2 DISABLED IDENTITIES INTO TEST'


def fail(message):
    raise RuntimeError(message)


def fetch_beam():
    from tools.e7a2c1_beam_voice_preflight import rows, uuid_value
    with contextlib.redirect_stdout(io.StringIO()), contextlib.redirect_stderr(io.StringIO()):
        from app.clients.core_api_client import core_api
        profiles = rows(core_api.get_active_voice_profiles())
        ids = [uuid_value(p['user_id']) for p in profiles]
        if len(ids) != EXPECTED_OWNERS or len(set(ids)) != EXPECTED_OWNERS:
            fail('BEAM owner inventory changed')
        users = {}
        for uid in ids:
            found = rows(core_api.get_user(uid))
            if len(found) != 1:
                fail('BEAM user lookup incomplete')
            users[uid] = found[0]
    return ids, users


def prepare_rows(ids, users):
    prepared = {}
    for uid in ids:
        parsed_uid, folded_user, folded_email, has_hash = user_fields(users[uid])
        if parsed_uid != uid:
            fail('BEAM user UUID mismatched')
        if has_hash:
            # Even if API starts returning password hashes later, migration must
            # explicitly review them and never copy them implicitly.
            fail('BEAM credentials newly exposed; re-review required')
        raw_user = value(users[uid], 'username', 'user_name').strip()
        raw_display = value(users[uid], 'display_name', 'displayname').strip()
        raw_email_value = value(users[uid], 'email')
        raw_email = raw_email_value.strip() if raw_email_value is not None else None
        if not 1 <= len(raw_user) <= 100 or not 1 <= len(raw_display) <= 200:
            fail('identity text exceeds schema limits')
        if raw_email is not None and len(raw_email) > 320:
            fail('email exceeds schema limit')
        normalized_email = raw_email.casefold() if raw_email else None
        if normalized_email is not None and len(normalized_email) > 320:
            fail('normalized email exceeds schema limit')
        prepared[uid] = (UUID(uid), raw_user, raw_display, raw_email or None, normalized_email, False)
    return prepared


def main():
    ap = argparse.ArgumentParser(description='Test-only two-owner Identity migration; read-only by default')
    ap.add_argument('--execute', action='store_true', help='Enable guarded test-only insert')
    args = ap.parse_args()
    if os.environ.get('E7A2C2_PG_DSN'):
        fail('override PostgreSQL DSN forbidden')
    if os.getcwd() not in sys.path:
        sys.path.insert(0, os.getcwd())
    import psycopg

    stage = 'BEAM_READ'
    conn = None
    password = None
    try:
        ids, users = fetch_beam()
        prepared = prepare_rows(ids, users)
        stage = 'PG_CONNECT'
        password = getpass.getpass('PostgreSQL transfer password (hidden): ')
        if not password:
            fail('empty password')
        conn = psycopg.connect(
            host='127.0.0.1', port=5432, dbname=DATABASE, user=LOGIN,
            password=password, connect_timeout=5, sslmode='prefer',
            application_name='e7a2c15_identity_import')
        password = None
        stage = 'PG_VALIDATE'
        with conn.cursor() as cur:
            cur.execute('SELECT current_database(),session_user,current_user')
            if cur.fetchone() != (DATABASE, LOGIN, LOGIN):
                fail('connection identity mismatch')
            cur.execute('SET LOCAL ROLE coreanalytics_e7a2_voice_migrator')
            cur.execute('SELECT session_user,current_user')
            if cur.fetchone() != (LOGIN, MIGRATOR):
                fail('role switch mismatch')
            cur.execute("SET LOCAL lock_timeout = '3s'")
            cur.execute("SET LOCAL statement_timeout = '20s'")
            cur.execute('SELECT pg_try_advisory_xact_lock(75421515)')
            if not cur.fetchone()[0]:
                fail('another identity import is active')
            cur.execute('SELECT count(*) FROM ca_identity.e7a2_voice_profile_candidate')
            cp = cur.fetchone()[0]
            cur.execute('SELECT count(*) FROM ca_identity.e7a2_voice_sample_candidate')
            cs = cur.fetchone()[0]
            if cp or cs:
                fail('Voice candidate not empty')
            cur.execute('SELECT user_id,username,email,email_normalized FROM ca_identity.user_account')
            dest = cur.fetchall()
            dest_three = [(uid, username, email) for uid, username, email, _ in dest]
            checks = report(users, dest_three, ids)
            print('E7-A2C15 CONTROLLED IDENTITY IMPORT')
            for key in ('voice_owners', 'pg_users','matched_uuid','missing_uuid',
                        'username_conflicts','email_conflicts','existing_uuid_metadata_drift',
                        'source_invalid_metadata', 'source_lookup_missing',
                        'source_username_duplicates','source_email_duplicates'):
                print(f'{key}: {checks[key]}')
            if (checks['voice_owners'], checks['pg_users'], checks['matched_uuid'], checks['missing_uuid']) != (
                EXPECTED_OWNERS, EXPECTED_PG_USERS, EXPECTED_EXISTING, EXPECTED_NEW):
                fail('inventory changed: run read-only reconciliation again')
            for key in ('username_conflicts','email_conflicts','source_invalid_metadata',
                        'source_lookup_missing','source_uuid_mismatch',
                        'source_username_duplicates','source_email_duplicates'):
                if checks[key]:
                    fail('reconciliation conflict')
            if checks['existing_uuid_metadata_drift'] != 1:
                fail('existing UUID drift changed; review before writing')
            existing_ids = {str(UUID(str(item[0]))) for item in dest}
            new_ids = set(ids) - existing_ids
            existing_email_normalized = {str(e).casefold() for _, _, _, e in dest if e}
            new_email_normalized = [prepared[uid][4] for uid in new_ids if prepared[uid][4]]
            if any(e in existing_email_normalized for e in new_email_normalized):
                fail('normalized-email collision with PostgreSQL')
            if any(n > 1 for n in Counter(new_email_normalized).values()):
                fail('normalized-email duplicate in source')
            if len(new_ids) != EXPECTED_NEW:
                fail('missing identity count changed')
            cur.execute("""SELECT a.attnotnull, pg_get_expr(d.adbin, d.adrelid)
                           FROM pg_attribute a
                           JOIN pg_class t ON t.oid = a.attrelid
                           JOIN pg_namespace n ON n.oid = t.relnamespace
                           LEFT JOIN pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum
                           WHERE n.nspname='ca_identity' AND t.relname='user_account'
                             AND a.attname='password_hash' AND NOT a.attisdropped""")
            if cur.fetchone() != (False, None):
                fail('password_hash column contract changed')
            if not args.execute:
                print('RESULT: READY_FOR_GUARDED_TEST_IMPORT; READ ONLY; rows_to_insert: 2')
                return 0
            # Grant is expected to be temporary and scoped to 6 named columns.
            # Never write password_hash and never enable password login.
            stage = 'CONFIRM'
            print('TEST ONLY: will INSERT two inactive users; NULL password hash; no existing updates.')
            confirmation = input('Type exact authorization phrase to proceed: ')
            if confirmation != CONFIRMATION:
                fail('operator declined commit')
            stage = 'PG_INSERT'
            stmt = '''INSERT INTO ca_identity.user_account
                      (user_id, username, display_name, email, email_normalized, is_active)
                      VALUES (%s, %s, %s, %s, %s, %s)'''
            for uid in sorted(new_ids):
                cur.execute(stmt, prepared[uid])
            cur.execute('SELECT count(*) FROM ca_identity.user_account')
            if cur.fetchone()[0] != EXPECTED_PG_USERS + EXPECTED_NEW:
                fail('post-insert total mismatch')
            cur.execute('SELECT count(*) FROM ca_identity.user_account WHERE user_id = ANY(%s::uuid[]) AND is_active = false',
                        ([UUID(uid) for uid in new_ids],))
            if cur.fetchone()[0] != EXPECTED_NEW:
                fail('new identities not inactive')
            # Password hashes are not selected: the migrator must not have that privilege.
            # Schema check ensures omission of password_hash yields SQL NULL.
        stage = 'COMMIT'
        conn.commit()
        print('RESULT: COMMITTED_TEST_ONLY; inserted_inactive_identities: 2')
        print('NOTE: pre-existing identity metadata drift was not modified')
        return 0
    except Exception:
        print('STOP: validation failed at stage ' + stage + ' (details withheld; transaction rolled back)')
        return 3
    finally:
        password = None
        if conn is not None:
            if not conn.closed:
                conn.rollback()
            conn.close()


if __name__ == '__main__':
    raise SystemExit(main())
