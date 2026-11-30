"""E6-E3: test-only positive-path PostgreSQL Connections read integration.

Committed, synthetic fixture rows are removed in finally. Existing migrated
connections and their owners are never modified. Use --cleanup RUN_UUID after
an interrupted run. Never run against a non-test database.
"""
from __future__ import annotations

import argparse
import os
from pathlib import Path
import subprocess
import uuid

from dotenv import load_dotenv

ROOT = Path(__file__).resolve().parents[1]
load_dotenv(ROOT / '.env', override=False)
DB = 'coreanalytics_c1_test'
SNAPSHOT = 'a31ffcd2-f27d-4b71-9c1d-e982c26aaced'
PREFIX = 'e6e3_'
NAMES = ('owner', 'editor', 'viewer', 'admin', 'outsider', 'group_editor',
         'inactive', 'inactive_group_actor', 'admin_group', 'share_group',
         'inactive_group', 'connection')


def pg(sql: str) -> str:
    result = subprocess.run(
        ['docker', 'exec', '-i', 'postgres-db', 'psql', '-X', '-q', '-t', '-A',
         '-U', 'postgres', '-d', DB, '-v', 'ON_ERROR_STOP=1'],
        input=sql, capture_output=True, text=True, timeout=40,
    )
    if result.returncode:
        raise RuntimeError('Test SQL failed: ' + result.stderr.strip()[-700:])
    return result.stdout.strip()


def ids_for(run: uuid.UUID):
    return {name: str(uuid.uuid5(run, name)) for name in NAMES}


def cleanup_sql(ids):
    user_ids = ','.join("'%s'::uuid" % ids[n] for n in NAMES[:8])
    group_ids = ','.join("'%s'::uuid" % ids[n] for n in ('admin_group','share_group','inactive_group'))
    return f"""
BEGIN;
SET LOCAL statement_timeout='15s';
DO $$ BEGIN
 IF current_database() <> '{DB}' THEN RAISE EXCEPTION 'Wrong database'; END IF;
END $$;
DELETE FROM ca_studio.object_share WHERE object_type='CONNECTION' AND object_id='{ids['connection']}'::uuid;
DELETE FROM ca_studio.object_owner WHERE object_type='CONNECTION' AND object_id='{ids['connection']}'::uuid;
DELETE FROM ca_studio.e6e_connection_candidate WHERE snapshot_id='{SNAPSHOT}'::uuid AND connection_id='{ids['connection']}'::uuid AND connection_name LIKE '{PREFIX}%';
DELETE FROM ca_studio.object_admin_group WHERE group_id='{ids['admin_group']}'::uuid;
DELETE FROM ca_identity.user_group_member WHERE user_id IN ({user_ids}) AND group_id IN ({group_ids});
DELETE FROM ca_identity.user_group WHERE group_id IN ({group_ids}) AND group_code LIKE '{PREFIX}%';
DELETE FROM ca_identity.user_account WHERE user_id IN ({user_ids}) AND username LIKE '{PREFIX}%';
COMMIT;
"""


def setup_sql(ids):
    users = ',\n'.join(
        f"('{ids[n]}'::uuid, '{PREFIX}{ids[n].replace('-','')}', 'E6E3 fixture {n}', NULL, {'FALSE' if n == 'inactive' else 'TRUE'})"
        for n in NAMES[:8]
    )
    groups = ',\n'.join(
        f"('{ids[n]}'::uuid, '{PREFIX}{ids[n].replace('-','')}', 'E6E3 fixture {n}', {'FALSE' if n == 'inactive_group' else 'TRUE'})"
        for n in ('admin_group','share_group','inactive_group')
    )
    members = ',\n'.join(
        f"('{ids[u]}'::uuid,'{ids[g]}'::uuid)"
        for u,g in [('admin','admin_group'),('group_editor','share_group'),('inactive_group_actor','inactive_group')]
    )
    shares = ',\n'.join(
        f"('CONNECTION','{ids['connection']}'::uuid,'{ptype}','{ids[p]}'::uuid,'{role}')"
        for ptype,p,role in [('USER','editor','EDITOR'),('USER','viewer','VIEWER'),
                             ('GROUP','share_group','EDITOR'),('GROUP','inactive_group','EDITOR')]
    )
    return f"""
BEGIN;
SET LOCAL statement_timeout='15s';
SET LOCAL lock_timeout='5s';
DO $$ BEGIN
 IF current_database() <> '{DB}' THEN RAISE EXCEPTION 'Wrong database'; END IF;
 IF (SELECT count(*) FROM ca_studio.e6e_connection_candidate WHERE snapshot_id='{SNAPSHOT}'::uuid) <> 8 THEN
   RAISE EXCEPTION 'Migrated Connections baseline changed; expected exactly eight'; END IF;
 IF (SELECT count(*) FROM ca_studio.object_owner WHERE object_type='CONNECTION') <> 8 THEN
   RAISE EXCEPTION 'Migrated Ownership baseline changed; expected exactly eight'; END IF;
 IF (SELECT count(*) FROM ca_studio.object_admin_group) <> 1 THEN
   RAISE EXCEPTION 'Admin mapping baseline changed; expected exactly one'; END IF;
END $$;
INSERT INTO ca_identity.user_account(user_id,username,display_name,password_hash,is_active) VALUES {users};
INSERT INTO ca_identity.user_group(group_id,group_code,group_name,is_active) VALUES {groups};
INSERT INTO ca_identity.user_group_member(user_id,group_id) VALUES {members};
INSERT INTO ca_studio.object_admin_group(group_id) VALUES ('{ids['admin_group']}'::uuid);
INSERT INTO ca_studio.object_owner(object_type,object_id,owner_user_id) VALUES
 ('CONNECTION','{ids['connection']}'::uuid,'{ids['owner']}'::uuid);
INSERT INTO ca_studio.object_share(object_type,object_id,principal_type,principal_id,access_role) VALUES {shares};
INSERT INTO ca_studio.e6e_connection_candidate(
 snapshot_id,connection_id,connection_name,connection_type,server_host,
 server_port,database_name,auth_type,login_username,encryption_key_version,
 encrypt_transport,trust_server_certificate,connection_timeout_seconds,
 source_is_active,created_by,created_at,credential_state
) VALUES (
 '{SNAPSHOT}'::uuid,'{ids['connection']}'::uuid,'{PREFIX}synthetic_test',
 'POSTGRESQL','127.0.0.1',5433,'test_only','PASSWORD',NULL,NULL,
 TRUE,FALSE,5,FALSE,'{ids['owner']}'::uuid,CURRENT_TIMESTAMP,'REKEY_REQUIRED'
);
COMMIT;
"""


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--cleanup', metavar='RUN_UUID')
    args = parser.parse_args()
    if (os.getenv('CORE_IDENTITY_PG_HOST') not in ('localhost','127.0.0.1','::1')
        or os.getenv('CORE_IDENTITY_PG_PORT') != '5433'
        or os.getenv('CORE_IDENTITY_PG_DATABASE') != DB
        or os.getenv('CORE_IDENTITY_PG_USER') != 'coreanalytics_app'
        or not os.getenv('CORE_IDENTITY_PG_PASSWORD')):
        raise SystemExit('STOP: explicit local test-only PostgreSQL configuration required')
    if args.cleanup:
        run = uuid.UUID(args.cleanup)
        pg(cleanup_sql(ids_for(run)))
        print('PASS: fixture cleanup for', run)
        return
    run = uuid.uuid4()
    ids = ids_for(run)
    print('E6-E3 RUN ID:', run, flush=True)
    print(f'Recovery: CORE_IDENTITY_PG_DATABASE={DB} PYTHONPATH=. python tools/e6e3_connections_positive_integration.py --cleanup {run}', flush=True)
    os.environ['STUDIO_CONNECTIONS_PG_PREVIEW_ENABLED'] = 'YES_LOCAL_ONLY'
    pg(setup_sql(ids))
    try:
        from app.services.studio_connections_pg_read import ConnectionPreviewError, list_connections_preview, mutate_connection_preview
        def rows(name):
            return list_connections_preview(ids[name], SNAPSHOT)
        for name, role in [('owner','OWNER'),('editor','EDITOR'),('viewer','VIEWER'),
                           ('group_editor','EDITOR')]:
            actual = rows(name)
            assert len(actual) == 1, (name,len(actual))
            assert actual[0]['connection_id'] == ids['connection'], name
            assert actual[0]['effective_role'] == role, (name,actual[0]['effective_role'])
            print(f'PASS: {name} sees synthetic Connection as {role}', flush=True)
        admin_rows = rows('admin')
        assert len(admin_rows) == 9, f'Admin expected eight migrated + one synthetic, got {len(admin_rows)}'
        assert all(row['effective_role']=='ADMIN' for row in admin_rows)
        print('PASS: admin sees 8 migrated + 1 synthetic Connections', flush=True)
        for name in ('outsider','inactive_group_actor'):
            assert rows(name) == [], name
            print(f'PASS: {name} sees no Connections', flush=True)
        try:
            rows('inactive')
        except ConnectionPreviewError as exc:
            assert str(exc) == 'OBJECT_ACCESS_ACTOR_INACTIVE'
            print('PASS: inactive actor denied', flush=True)
        else:
            raise AssertionError('Inactive actor unexpectedly authorized')
        sensitive = {'encrypted_password','password','api_key','secret','token','encryption_key'}
        for row in admin_rows:
            assert row['credential_state'] == 'REKEY_REQUIRED'
            assert row['is_active'] is False and row['can_test_connection'] is False
            assert not (set(row) & sensitive), 'Secret-like key appeared in response'
        print('PASS: all Connections remain REKEY_REQUIRED and unusable; no secret fields', flush=True)
        try:
            mutate_connection_preview()
        except ConnectionPreviewError as exc:
            assert str(exc)=='PG_CONNECTIONS_WRITE_DISABLED'
            print('PASS: write preview denied', flush=True)
        else:
            raise AssertionError('Write preview unexpectedly permitted')
        print('RESULT: E6-E3 POSITIVE-PATH READ INTEGRATION PASS (not Flask HTTP)', flush=True)
    finally:
        pg(cleanup_sql(ids))
        print('PASS: committed synthetic fixtures cleaned up', flush=True)


if __name__ == '__main__':
    main()
