"""E7-A2C14: BEAM voice-owner Identity reconciliation, READ ONLY.

Never prints user IDs, names, email, password hashes, or biometric payloads.
Connects through the E7-A2C12 restricted transfer login, then SET LOCAL ROLE.
No inserts, no exports, and always rolls back PostgreSQL transaction.
"""
from __future__ import annotations

import contextlib
import getpass
import io
import os
import sys
from collections import Counter
from uuid import UUID

DATABASE = 'coreanalytics_c1_test'
LOGIN = 'coreanalytics_e7a2_voice_transfer_login'
MIGRATOR = 'coreanalytics_e7a2_voice_migrator'


def value(row, *keys):
    low = {str(k).lower(): v for k, v in row.items()}
    for key in keys:
        if key.lower() in low:
            return low[key.lower()]
    return None


def user_fields(row):
    """Reduce an API row to non-secret data needed for collision checks."""
    from tools.e7a2c1_beam_voice_preflight import uuid_value
    uid = uuid_value(value(row, 'user_id', 'userid'))
    name = value(row, 'username', 'user_name')
    display = value(row, 'display_name', 'displayname')
    email = value(row, 'email')
    if not isinstance(name, str) or not name.strip():
        raise ValueError('missing username')
    if not isinstance(display, str) or not display.strip():
        raise ValueError('missing display name')
    if email is not None and not isinstance(email, str):
        raise ValueError('invalid email')
    password_hash = value(row, 'password_hash', 'passwordhash')
    return uid, name.strip().casefold(), (email or '').strip().casefold(), bool(password_hash)


def report(source, dest, owner_ids):
    """Calculate ONLY counts, no user identifiers returned."""
    from tools.e7a2c1_beam_voice_preflight import uuid_value
    owner_ids = {uuid_value(x) for x in owner_ids}
    by_id = {}
    invalid = missing = mismatched = 0
    hash_present = hash_absent = 0
    for uid in owner_ids:
        if uid not in source:
            missing += 1
            continue
        try:
            source_uid, username, email, has_hash = user_fields(source[uid])
            if source_uid != uid:
                mismatched += 1
                continue
            by_id[uid] = (username, email)
            hash_present += int(has_hash)
            hash_absent += int(not has_hash)
        except (ValueError, TypeError, KeyError):
            invalid += 1
    pg_by_id = {str(UUID(str(u))): (str(n).strip().casefold(), (e or '').strip().casefold()) for u, n, e in dest}
    pg_by_user = {}
    pg_by_email = {}
    for uid, (username, email) in pg_by_id.items():
        pg_by_user.setdefault(username, set()).add(uid)
        if email:
            pg_by_email.setdefault(email, set()).add(uid)
    matched = len(owner_ids & pg_by_id.keys())
    username_conflicts = email_conflicts = existing_uuid_metadata_drift = 0
    for uid, (username, email) in by_id.items():
        if uid in pg_by_id:
            if pg_by_id[uid] != (username, email):
                existing_uuid_metadata_drift += 1
            continue
        if pg_by_user.get(username, set()) - {uid}:
            username_conflicts += 1
        if email and pg_by_email.get(email, set()) - {uid}:
            email_conflicts += 1
    missing_rows = [by_id[u] for u in by_id if u not in pg_by_id]
    source_username_duplicates = sum(x - 1 for x in Counter(u for u, _ in missing_rows).values() if x > 1)
    source_email_duplicates = sum(x - 1 for x in Counter(e for _, e in missing_rows if e).values() if x > 1)
    return {
        'voice_owners': len(owner_ids), 'pg_users': len(pg_by_id), 'matched_uuid': matched,
        'missing_uuid': len(owner_ids) - matched, 'source_lookup_missing': missing,
        'source_invalid_metadata': invalid, 'source_uuid_mismatch': mismatched,
        'api_password_hash_present': hash_present, 'api_password_hash_unavailable': hash_absent,
        'username_conflicts': username_conflicts, 'email_conflicts': email_conflicts,
        'existing_uuid_metadata_drift': existing_uuid_metadata_drift,
        'source_username_duplicates': source_username_duplicates,
        'source_email_duplicates': source_email_duplicates,
    }


def run() -> int:
    if len(sys.argv) != 1 or os.environ.get('E7A2C2_PG_DSN'):
        print('STOP: no arguments or override DSN permitted')
        return 2
    if os.getcwd() not in sys.path:
        sys.path.insert(0, os.getcwd())
    try:
        import psycopg
        from tools.e7a2c1_beam_voice_preflight import rows, uuid_value
    except ImportError:
        print('STOP: required dependency or source script unavailable')
        return 2
    password = getpass.getpass('PostgreSQL transfer password (hidden): ')
    if not password:
        print('STOP: empty password')
        return 2
    stage = 'PG_CONNECT'
    conn = None
    try:
        conn = psycopg.connect(host='127.0.0.1', port=5432, dbname=DATABASE,
            user=LOGIN, password=password, connect_timeout=5, sslmode='prefer',
            application_name='e7a2c14_reconcile_preflight')
        stage = 'PG_READ'
        with conn.cursor() as c:
            c.execute('SELECT current_database(), session_user, current_user')
            if c.fetchone() != (DATABASE, LOGIN, LOGIN):
                raise ValueError('wrong connection identity')
            c.execute('SET LOCAL ROLE coreanalytics_e7a2_voice_migrator')
            c.execute('SELECT session_user, current_user')
            if c.fetchone() != (LOGIN, MIGRATOR):
                raise ValueError('wrong effective role')
            c.execute("SET LOCAL statement_timeout = '15s'")
            c.execute('SELECT count(*) FROM ca_identity.e7a2_voice_profile_candidate')
            cp = c.fetchone()[0]
            c.execute('SELECT count(*) FROM ca_identity.e7a2_voice_sample_candidate')
            cs = c.fetchone()[0]
            if cp or cs:
                print('STOP: candidate tables not empty; no operations performed')
                return 3
            c.execute('SELECT user_id, username, email FROM ca_identity.user_account')
            pg_users = c.fetchall()
        stage = 'BEAM_PROFILE_READ'
        with contextlib.redirect_stdout(io.StringIO()), contextlib.redirect_stderr(io.StringIO()):
            from app.clients.core_api_client import core_api
            profiles = rows(core_api.get_active_voice_profiles())
            ids = [uuid_value(p['user_id']) for p in profiles]
        if not ids or len(ids) != len(set(ids)):
            print('STOP: empty or non-unique active Voice owners')
            return 3
        stage = 'BEAM_USER_LOOKUP'
        beam_users = {}
        missing_api = 0
        for uid in ids:
            try:
                with contextlib.redirect_stdout(io.StringIO()), contextlib.redirect_stderr(io.StringIO()):
                    result = rows(core_api.get_user(uid))
                if len(result) != 1:
                    missing_api += 1
                else:
                    beam_users[uid] = result[0]
            except Exception:
                missing_api += 1
        stage = 'RECONCILE'
        counts = report(beam_users, pg_users, ids)
        counts['beam_user_lookup_failed'] = missing_api
        print('E7-A2C14 IDENTITY RECONCILIATION (READ ONLY)')
        for k, v in counts.items():
            print(f'{k}: {v}')
        critical = ('source_lookup_missing', 'source_invalid_metadata',
                    'source_uuid_mismatch', 'username_conflicts', 'email_conflicts',
                    'source_username_duplicates', 'source_email_duplicates',
                    'beam_user_lookup_failed')
        if any(counts[k] for k in critical):
            print('RESULT: BLOCKED — investigate metadata/collisions before importing')
            return 4
        if counts['missing_uuid'] == 0:
            print('RESULT: UUID_MAPPING_COMPLETE; no import needed')
            return 0
        print('RESULT: METADATA_RECONCILED; controlled Identity import still required')
        print('NOTE: API hash presence does NOT authorize copying passwords or prove hash compatibility')
        return 0
    except Exception:
        print('STOP: validation failed at stage ' + stage + ' (details withheld)')
        return 3
    finally:
        if conn is not None:
            try:
                conn.rollback()
            finally:
                conn.close()
        password = None


if __name__ == '__main__':
    raise SystemExit(run())
