"""E7-A2C2: opt-in, atomic BEAM -> isolated PostgreSQL voice candidate transfer.

Default is dry-run; never prints user IDs, embeddings, paths or connection strings.
Requires psycopg 3, E7A2C2_PG_DSN and explicit --confirm-read-beam-voice.
"""
from __future__ import annotations

import argparse
import base64
import contextlib
import io
import math
import os
import struct
from uuid import UUID

from tools.e7a2c1_beam_voice_preflight import audit, rows, uuid_value

ALLOWED_DATABASES = {'coreanalytics_c1_test', 'coreanalytics_c1_staging'}
PROFILE = 'ca_identity.e7a2_voice_profile_candidate'
SAMPLE = 'ca_identity.e7a2_voice_sample_candidate'
LOGIN_ROLE = 'coreanalytics_e7a2_voice_transfer_login'
MIGRATOR_ROLE = 'coreanalytics_e7a2_voice_migrator'


def embedding_bytes(value, dimension=None):
    if not isinstance(value, str) or len(value) > 400000:
        raise ValueError('invalid embedding')
    result = base64.b64decode(value, validate=True)
    if not result or len(result) % 4 or len(result) > 65536 * 4:
        raise ValueError('invalid embedding dimensions')
    if dimension is not None and len(result) // 4 != dimension:
        raise ValueError('embedding dimension mismatch')
    if not all(math.isfinite(x) for x in struct.unpack('<' + str(len(result)//4) + 'f', result)):
        raise ValueError('invalid embedding values')
    return result


def fetch_source():
    from app.clients.core_api_client import core_api
    # The existing client logs profile IDs when reading samples. Suppress all
    # output from this legacy client, including potential exception details.
    with contextlib.redirect_stdout(io.StringIO()), contextlib.redirect_stderr(io.StringIO()):
        profiles = rows(core_api.get_active_voice_profiles())
        samples = {uuid_value(p['voice_profile_id']): rows(core_api.get_voice_samples(uuid_value(p['voice_profile_id'])))
                   for p in profiles}
    counts = audit(profiles, lambda pid: {'data': samples[pid]})
    errors = ('profiles_invalid', 'sample_api_errors', 'samples_invalid',
              'profiles_without_valid_samples', 'sample_count_mismatches')
    if any(counts.get(x, 0) for x in errors) or counts.get('profiles_seen', 0) != counts.get('profiles_valid', 0):
        raise ValueError('source preflight anomalies')
    if counts.get('profiles_valid', 0) == 0:
        raise ValueError('source has no active profiles; refusing empty transfer')
    profile_data, sample_data = [], []
    pids, uids, sids = set(), set(), set()
    for p in profiles:
        pid = uuid_value(p['voice_profile_id']); uid = uuid_value(p['user_id'])
        if pid in pids or uid in uids: raise ValueError('duplicate identity')
        pids.add(pid); uids.add(uid)
        centroid = embedding_bytes(p['centroid_embedding_base64'])
        dim = len(centroid)//4
        model = p['model_name']; version = p['model_version']
        threshold = float(p['threshold'])
        pp = samples[pid]
        if not 1 <= len(pp) <= 1000: raise ValueError('invalid sample count')
        profile_data.append((pid, uid, model, version, dim, threshold, centroid, len(pp)))
        for s in pp:
            sid = uuid_value(s['voice_sample_id'])
            if sid in sids: raise ValueError('duplicate voice sample id')
            sids.add(sid)
            # preserve is_valid; the source preflight checks embedding and sample shape
            valid = s.get('is_valid', True)
            if type(valid) is not bool: raise ValueError('invalid sample validity')
            path = s['storage_path']
            if not isinstance(path, str) or not 1 <= len(path.strip()) <= 1024:
                raise ValueError('invalid storage path')
            sample_data.append((sid, pid, s['sample_no'], path, s['duration_ms'],
                                float(s['quality_score']), embedding_bytes(s['embedding_base64'], dim), valid))
    return profile_data, sample_data


def validate_database(conn, profile_data):
    with conn.cursor() as c:
        c.execute('SELECT current_database(), current_setting(\'transaction_read_only\'), current_user, '
                  '(SELECT rolsuper FROM pg_roles WHERE rolname=current_user)')
        db, readonly, role, superuser = c.fetchone()
        if db != 'coreanalytics_c1_test' or superuser or role != MIGRATOR_ROLE:
            raise RuntimeError('forbidden target DB or DB role (requires non-superuser migration role)')
        if readonly != 'off':
            raise RuntimeError('requires writable transaction for atomic dry-run/commit validation')
        c.execute("SELECT to_regclass(%s), to_regclass(%s)", (PROFILE, SAMPLE))
        if any(x is None for x in c.fetchone()):
            raise RuntimeError('candidate voice tables missing')
        c.execute(f'SELECT count(*) FROM {PROFILE}')
        pcount = c.fetchone()[0]
        c.execute(f'SELECT count(*) FROM {SAMPLE}')
        scount = c.fetchone()[0]
        if pcount or scount:
            raise RuntimeError('candidate voice tables not empty; refusing to overwrite or merge')
        c.execute('SELECT count(*) FROM ca_identity.user_account WHERE user_id = ANY(%s::uuid[])',
                  ([p[1] for p in profile_data],))
        if c.fetchone()[0] != len(profile_data):
            raise RuntimeError('one or more voice user IDs not found in native Identity')


def main():
    p = argparse.ArgumentParser(description='Atomic voice test migration (dry-run by default)')
    p.add_argument('--confirm-read-beam-voice', action='store_true', required=True)
    p.add_argument('--commit-test-transfer', action='store_true')
    p.add_argument('--confirm-sensitive-test-data', action='store_true')
    args = p.parse_args()
    if args.commit_test_transfer and not args.confirm_sensitive_test_data:
        p.error('commit requires --confirm-sensitive-test-data')
    dsn = os.environ.get('E7A2C2_PG_DSN', '').strip()
    if not dsn:
        print('STOP: set E7A2C2_PG_DSN to a restricted test-only PostgreSQL migrator DSN (never share it)')
        return 2
    try:
        import psycopg
        with psycopg.connect(dsn, connect_timeout=5, application_name='e7a2c3_candidate_transfer') as conn:
            # Verify authenticated login identity BEFORE any BEAM request, and
            # use NOINHERIT role membership to temporarily assume minimal grants.
            with conn.cursor() as c:
                c.execute('SELECT current_database(), session_user, current_user')
                db, session_role, current_role = c.fetchone()
                if db != 'coreanalytics_c1_test' or session_role != LOGIN_ROLE or current_role != LOGIN_ROLE:
                    raise RuntimeError('only dedicated test login accepted')
                c.execute('SET LOCAL ROLE coreanalytics_e7a2_voice_migrator')
                c.execute('SELECT current_user, session_user')
                effective_role, verified_login = c.fetchone()
                if effective_role != MIGRATOR_ROLE or verified_login != LOGIN_ROLE:
                    raise RuntimeError('role transition failed')
                c.execute("SELECT set_config('lock_timeout', %s, true)", ('3s',))
                c.execute("SELECT set_config('statement_timeout', %s, true)", ('30000',))
            if True:
                with conn.cursor() as c:
                    c.execute(f'SELECT count(*) FROM {PROFILE}')
                    pcount = c.fetchone()[0]
                    c.execute(f'SELECT count(*) FROM {SAMPLE}')
                    scount = c.fetchone()[0]
                    if pcount or scount:
                        raise RuntimeError('candidate tables must be empty')
                with contextlib.redirect_stdout(io.StringIO()), contextlib.redirect_stderr(io.StringIO()):
                    # Source values are used in memory, not dumped into files.
                    profile_data, sample_data = fetch_source()
                validate_database(conn, profile_data)
                with conn.cursor() as c:
                    for row in profile_data:
                        c.execute(f'''INSERT INTO {PROFILE}
                            (voice_profile_id,user_id,model_name,model_version,embedding_dimension,
                             threshold,centroid_embedding,sample_count,profile_status)
                            VALUES (%s,%s,%s,%s,%s,%s,%s,%s,'ACTIVE')''', row)
                    for row in sample_data:
                        c.execute(f'''INSERT INTO {SAMPLE}
                            (voice_sample_id,voice_profile_id,sample_no,storage_path,duration_ms,
                             quality_score,embedding,is_valid)
                            VALUES (%s,%s,%s,%s,%s,%s,%s,%s)''', row)
                    c.execute(f'SELECT count(*) FROM {PROFILE}')
                    if c.fetchone()[0] != len(profile_data): raise RuntimeError('profile parity failed')
                    c.execute(f'SELECT count(*) FROM {SAMPLE}')
                    if c.fetchone()[0] != len(sample_data): raise RuntimeError('sample parity failed')
                if not args.commit_test_transfer:
                    conn.rollback()
                    print(f'PASS: DRY RUN rolled back; profiles={len(profile_data)}, samples={len(sample_data)}')
                    print('NO BIOMETRIC CONTENT EXPORTED OR COMMITTED')
                    return 0
            # psycopg connection context commits on success
        print(f'PASS: isolated TEST candidate transfer committed; profiles={len(profile_data)}, samples={len(sample_data)}')
        print('VOICE LOGIN STILL DISABLED. VERIFY DATABASE AND STORAGE BEFORE USE.')
        return 0
    except Exception:
        print('STOP: source, identity or database validation failed; no commit (details withheld)')
        return 3


if __name__ == '__main__':
    raise SystemExit(main())
