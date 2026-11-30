"""E7-A2C13: read-only count-based BEAM Voice -> PG Identity UUID mapping probe.

Requires psycopg v3; run inside network namespace postgres-db. No writes or
biometric samples/embeddings are printed, exported, or stored on disk.
"""
from __future__ import annotations

import contextlib
import getpass
import io
import os
import sys

LOGIN = 'coreanalytics_e7a2_voice_transfer_login'
MIGRATOR = 'coreanalytics_e7a2_voice_migrator'
DATABASE = 'coreanalytics_c1_test'


def run() -> int:
    if len(sys.argv) != 1:
        print('STOP: no command-line arguments accepted')
        return 2
    if os.environ.get('E7A2C2_PG_DSN'):
        print('STOP: E7A2C2_PG_DSN must be unset')
        return 2
    if os.getcwd() not in sys.path:
        sys.path.insert(0, os.getcwd())
    try:
        import psycopg
    except ImportError:
        print('STOP: missing psycopg v3')
        return 2
    password = getpass.getpass('PostgreSQL transfer password (hidden): ')
    if not password:
        print('STOP: password empty')
        return 2
    stage = 'PG_CONNECT'
    conn = None
    try:
        conn = psycopg.connect(host='127.0.0.1', port=5432,
                               user=LOGIN, password=password, dbname=DATABASE,
                               sslmode='prefer', connect_timeout=5,
                               application_name='e7a2c13_identity_probe')
        stage = 'PG_ROLE'
        with conn.cursor() as cursor:
            cursor.execute('SELECT current_database(), session_user, current_user')
            if cursor.fetchone() != (DATABASE, LOGIN, LOGIN):
                print('STOP: unexpected database or login identity')
                return 3
            cursor.execute('SET LOCAL ROLE coreanalytics_e7a2_voice_migrator')
            cursor.execute('SELECT current_user, session_user')
            if cursor.fetchone() != (MIGRATOR, LOGIN):
                print('STOP: role transition mismatch')
                return 3
            cursor.execute('SET LOCAL statement_timeout = 15000')
            stage = 'PG_READ'
            cursor.execute('SELECT count(*) FROM ca_identity.user_account')
            native_count = cursor.fetchone()[0]
            cursor.execute('SELECT count(*) FROM ca_identity.e7a2_voice_profile_candidate')
            candidate_profiles = cursor.fetchone()[0]
            cursor.execute('SELECT count(*) FROM ca_identity.e7a2_voice_sample_candidate')
            candidate_samples = cursor.fetchone()[0]
        if candidate_profiles or candidate_samples:
            print('STOP: candidate tables not empty')
            return 3
        stage = 'BEAM_READ'
        with contextlib.redirect_stdout(io.StringIO()), contextlib.redirect_stderr(io.StringIO()):
            from tools.e7a2c1_beam_voice_preflight import rows, uuid_value
            from app.clients.core_api_client import core_api
            profiles = rows(core_api.get_active_voice_profiles())
            ids = [str(uuid_value(row['user_id'])) for row in profiles]
        if not ids or len(ids) != len(set(ids)):
            print('STOP: BEAM voice profile owners empty or duplicated')
            return 3
        stage = 'PG_MATCH'
        with conn.cursor() as cursor:
            cursor.execute('SELECT count(*) FROM ca_identity.user_account WHERE user_id = ANY(%s::uuid[])', (ids,))
            matched = cursor.fetchone()[0]
        print('BEAM active voice profiles:', len(profiles))
        print('BEAM distinct voice owners:', len(ids))
        print('Native Identity users:', native_count)
        print('Matched UUID owners:', matched)
        print('Missing UUID owners:', len(ids) - matched)
        print('Candidate profiles/samples:', candidate_profiles, '/', candidate_samples)
        print('READ ONLY: no Voice samples fetched; profile embedding payload ignored; no database writes')
        if matched != len(ids):
            print('RESULT: IDENTITY_MAPPING_INCOMPLETE; transfer blocked')
            return 4
        print('RESULT: IDENTITY_MAPPING_PASS; investigate other transfer validation if needed')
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
