#!/usr/bin/env python3
"""E6-E4C: ephemeral Python AES-GCM -> PG function integration on isolated DB.

Never connect this tool or e6e4b_write_test to Flask / production.
Requires local docker postgres-db superuser for test fixture setup and cleanup.
The run ID is printed for recovery; secrets/ciphertext are never printed.
"""
from __future__ import annotations

import argparse
import base64
import json
import os
import secrets
import subprocess
import sys
import uuid
from pathlib import Path

from dotenv import load_dotenv

ROOT = Path(__file__).resolve().parents[1]
DB = 'coreanalytics_c1_test'
NAMESPACE = uuid.UUID('555eab11-e4c0-4d18-a47c-0435e6e4c000')


def ids(run):
    return {k: str(uuid.uuid5(NAMESPACE, f'E6E4C:{run}:{k}')) for k in ('owner', 'outsider', 'connection')}


def run_psql(sql, *, rows=False):
    cmd = ['docker', 'exec', '-i', 'postgres-db', 'psql', '-X', '-q',
           '-U', 'postgres', '-d', DB, '-v', 'ON_ERROR_STOP=1', '-A', '-t']
    proc = subprocess.run(cmd, input=sql, text=True, capture_output=True, timeout=25)
    if proc.returncode:
        # Do not emit DB stdout/stderr in case of unexpected sensitive diagnostics.
        raise RuntimeError(f'ADMIN_SQL_FAILED (exit={proc.returncode}); inspect test DB locally')
    return proc.stdout.strip() if rows else None


def preflight():
    if os.getenv('CORE_IDENTITY_PG_DATABASE') != DB:
        raise RuntimeError('TEST_DB_ONLY')
    if os.getenv('CORE_IDENTITY_PG_HOST') not in ('127.0.0.1', 'localhost', '::1'):
        raise RuntimeError('LOCAL_HOST_ONLY')
    if os.getenv('CORE_IDENTITY_PG_PORT') != '5433' or os.getenv('CORE_IDENTITY_PG_USER') != 'coreanalytics_app':
        raise RuntimeError('TEST_APP_ROLE_ONLY')
    if not os.getenv('CORE_IDENTITY_PG_PASSWORD'):
        raise RuntimeError('APP_PG_PASSWORD_MISSING')
    # Explicit confirmation prevents this tool being run against a non-test container alias.
    actual = run_psql('SELECT current_database() || chr(9) || current_user;', rows=True)
    if actual != 'coreanalytics_c1_test\tpostgres':
        raise RuntimeError('ADMIN_DB_IDENTITY_INVALID')


def prepare(run, d):
    sql = f"""
BEGIN;
DO $$ BEGIN IF current_database() <> '{DB}' THEN RAISE EXCEPTION 'TEST ONLY'; END IF; END $$;
INSERT INTO ca_identity.user_account(user_id,username,display_name,password_hash,is_active)
VALUES ('{d['owner']}'::uuid,'e6e4c_{run.hex}_owner','E6E4C synthetic owner',NULL,true),
       ('{d['outsider']}'::uuid,'e6e4c_{run.hex}_outsider','E6E4C synthetic outsider',NULL,true);
COMMIT;
"""
    run_psql(sql)


def cleanup(run, d):
    # Strict, predictable UUIDs; verifies test-only username prefix before removal.
    sql = f"""
BEGIN;
DO $$ BEGIN IF current_database() <> '{DB}' THEN RAISE EXCEPTION 'TEST ONLY'; END IF;
 IF EXISTS (SELECT 1 FROM ca_identity.user_account WHERE user_id IN ('{d['owner']}', '{d['outsider']}')
            AND username NOT LIKE 'e6e4c_{run.hex}_%') THEN
    RAISE EXCEPTION 'CLEANUP_OWNERSHIP_MISMATCH'; END IF;
 IF EXISTS (SELECT 1 FROM ca_studio.e6e4b_connection_test WHERE connection_id='{d['connection']}'::uuid
            AND connection_name NOT LIKE 'E6E4C %') THEN
    RAISE EXCEPTION 'CLEANUP_CONNECTION_MISMATCH'; END IF;
END $$;
DELETE FROM ca_studio.e6e4b_audit_test WHERE connection_id='{d['connection']}'::uuid
  AND actor_user_id IN ('{d['owner']}'::uuid,'{d['outsider']}'::uuid);
DELETE FROM ca_studio.e6e4_connection_secret_test WHERE connection_id='{d['connection']}'::uuid
  AND EXISTS (SELECT 1 FROM ca_studio.object_owner WHERE object_type='CONNECTION'
              AND object_id='{d['connection']}'::uuid AND owner_user_id='{d['owner']}'::uuid);
DELETE FROM ca_studio.e6e4b_connection_test WHERE connection_id='{d['connection']}'::uuid
  AND EXISTS (SELECT 1 FROM ca_studio.object_owner WHERE object_type='CONNECTION'
              AND object_id='{d['connection']}'::uuid AND owner_user_id='{d['owner']}'::uuid);
DELETE FROM ca_studio.object_owner WHERE object_type='CONNECTION'
  AND object_id='{d['connection']}'::uuid AND owner_user_id='{d['owner']}'::uuid;
DELETE FROM ca_identity.user_account WHERE user_id='{d['owner']}'::uuid
  AND username='e6e4c_{run.hex}_owner';
DELETE FROM ca_identity.user_account WHERE user_id='{d['outsider']}'::uuid
  AND username='e6e4c_{run.hex}_outsider';
COMMIT;
"""
    run_psql(sql)
    remains = run_psql(f"""
SELECT (SELECT count(*) FROM ca_identity.user_account WHERE user_id IN ('{d['owner']}','{d['outsider']}'))
 + (SELECT count(*) FROM ca_studio.object_owner WHERE object_type='CONNECTION' AND object_id='{d['connection']}')
 + (SELECT count(*) FROM ca_studio.e6e4b_connection_test WHERE connection_id='{d['connection']}')
 + (SELECT count(*) FROM ca_studio.e6e4b_audit_test WHERE connection_id='{d['connection']}')
 + (SELECT count(*) FROM ca_studio.e6e4_connection_secret_test WHERE connection_id='{d['connection']}');
""", rows=True)
    if remains != '0':
        raise RuntimeError('CLEANUP_INCOMPLETE')


def snapshot(d):
    # Superuser-only introspection, never give vault SELECT to app role.
    sql = f"""
SELECT json_build_object(
 'metadata_count',(SELECT count(*) FROM ca_studio.e6e4b_connection_test WHERE connection_id='{d['connection']}'),
 'name',(SELECT connection_name FROM ca_studio.e6e4b_connection_test WHERE connection_id='{d['connection']}'),
 'active',(SELECT is_active FROM ca_studio.e6e4b_connection_test WHERE connection_id='{d['connection']}'),
 'owner_count',(SELECT count(*) FROM ca_studio.object_owner WHERE object_type='CONNECTION' AND object_id='{d['connection']}'),
 'audit_count',(SELECT count(*) FROM ca_studio.e6e4b_audit_test WHERE connection_id='{d['connection']}'),
 'secret',(SELECT json_build_object('algorithm',algorithm,'key_version',key_version,
      'nonce',encode(nonce,'base64'),'ciphertext',encode(ciphertext,'base64'))
      FROM ca_studio.e6e4_connection_secret_test WHERE connection_id='{d['connection']}')
)::text;
"""
    return json.loads(run_psql(sql, rows=True))


def envelope(raw):
    sec = raw['secret']
    assert sec and sec['algorithm'] == 'AES-256-GCM'
    return {'algorithm': sec['algorithm'], 'key_version': sec['key_version'],
            'nonce': base64.b64decode(sec['nonce']), 'ciphertext': base64.b64decode(sec['ciphertext'])}


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--cleanup', metavar='RUN_UUID', help='Recover only fixtures of this E6-E4C run')
    args = ap.parse_args()
    load_dotenv(ROOT / '.env', override=False)
    preflight()
    run = uuid.UUID(args.cleanup) if args.cleanup else uuid.uuid4()
    d = ids(run)
    if args.cleanup:
        cleanup(run, d)
        print('PASS: E6-E4C recovery cleanup completed')
        return

    print('E6-E4C RUN ID:', run)
    print('Recovery: CORE_IDENTITY_PG_DATABASE=coreanalytics_c1_test PYTHONPATH=. '
          f'python tools/e6e4c_python_pg_integration.py --cleanup {run}')

    # Generated only in memory; not saved to files or shell history.
    os.environ['E6E4_VAULT_TEST_ONLY'] = 'YES_LOCAL_ONLY'
    os.environ['E6E4B_WRITE_TEST_ONLY'] = 'YES_LOCAL_ONLY'
    os.environ['E6E4_VAULT_KEY_B64'] = base64.b64encode(secrets.token_bytes(32)).decode('ascii')
    from app.services.studio_connections_pg_write_test import write_test
    from app.services.studio_connection_vault_pg import unseal, VaultError
    from psycopg import errors

    prepared = False
    try:
        prepare(run, d)
        prepared = True
        first = 'synthetic-e6e4c-secret-1'
        second = 'synthetic-e6e4c-secret-2'
        assert write_test(d['owner'], 'CREATE', d['connection'], name='E6E4C synthetic',
                          kind='POSTGRESQL', host='localhost', port=5433,
                          database='synthetic', auth='PASSWORD', login='e6e4c', secret=first) == 'OK'
        s = snapshot(d)
        assert s['metadata_count'] == 1 and s['owner_count'] == 1 and s['audit_count'] == 1
        assert unseal(d['connection'], envelope(s)) == first
        print('PASS: Python AES-GCM CREATE persisted atomically; ciphertext decrypts')

        # AAD binding must reject a distinct UUID even when ciphertext is valid.
        try:
            unseal(d['owner'], envelope(s))
            raise AssertionError('AAD binding bypassed')
        except VaultError as exc:
            assert exc.code == 'VAULT_AUTHENTICATION_FAILED'
        print('PASS: Connection UUID binding rejects ciphertext substitution')

        assert write_test(d['owner'], 'UPDATE', d['connection'], name='E6E4C updated') == 'OK'
        assert write_test(d['owner'], 'REKEY', d['connection'], secret=second) == 'OK'
        rekeyed = snapshot(d)
        assert rekeyed['name'] == 'E6E4C updated' and rekeyed['audit_count'] == 3
        assert unseal(d['connection'], envelope(rekeyed)) == second
        assert envelope(rekeyed)['ciphertext'] != envelope(s)['ciphertext']
        print('PASS: UPDATE + REKEY persisted; new sealed secret decrypts')

        # Application role must be unable to select directly from vault.
        from app.services.studio_connections_pg_write_test import _connection
        try:
            with _connection() as conn, conn.cursor() as cur:
                cur.execute('SELECT ciphertext FROM ca_studio.e6e4_connection_secret_test LIMIT 1')
            raise AssertionError('APP_VAULT_SELECT_GRANTED')
        except errors.InsufficientPrivilege:
            print('PASS: app role denied direct vault SELECT')

        before = snapshot(d)
        try:
            write_test(d['outsider'], 'UPDATE', d['connection'], name='E6E4C unauthorized')
            raise AssertionError('OUTSIDER_ALLOWED')
        except errors.InsufficientPrivilege:
            pass
        after = snapshot(d)
        assert after == before
        print('PASS: outsider denied, zero metadata/secret/audit changes')

        # Invalid port violates DB check during UPDATE, must rollback audit and metadata.
        try:
            write_test(d['owner'], 'UPDATE', d['connection'], name='E6E4C invalid', port=99999)
            raise AssertionError('INVALID_PORT_ALLOWED')
        except errors.CheckViolation:
            pass
        assert snapshot(d) == before
        print('PASS: failing SQL UPDATE rolls back metadata and audit')

        assert write_test(d['owner'], 'DEACTIVATE', d['connection']) == 'OK'
        final = snapshot(d)
        assert final['active'] is False and final['audit_count'] == 4
        assert unseal(d['connection'], envelope(final)) == second
        print('PASS: DEACTIVATE and audit; secret remains encrypted and readable internally')
        print('RESULT: E6-E4C PYTHON -> POSTGRESQL INTEGRATION PASS (NOT HTTP)')
    finally:
        if prepared:
            try:
                cleanup(run, d)
                print('PASS: committed synthetic E6-E4C fixtures cleaned up')
            except Exception as exc:
                print(f'CLEANUP FAILED: {type(exc).__name__}: {exc}', file=sys.stderr)
                print('Use Recovery command above after checking isolated test DB.', file=sys.stderr)
                raise
        os.environ.pop('E6E4_VAULT_KEY_B64', None)


if __name__ == '__main__':
    try:
        main()
    except Exception as exc:
        print(f'FAIL: {type(exc).__name__}: {exc}', file=sys.stderr)
        sys.exit(1)
