"""E6-D4D: real PostgreSQL Ownership repository integration, isolated test DB only.

No running Flask service, BEAM, or primary DB is touched. Fixture rows are
committed briefly so separate repository connections can see them, then removed.
Use --cleanup RUN_ID if the process exits unexpectedly after fixture setup.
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
PREFIX = 'e6d4d_'

def pg(sql: str) -> str:
    result = subprocess.run([
        'docker', 'exec', '-i', 'postgres-db', 'psql', '-X', '-q', '-t', '-A',
        '-U', 'postgres', '-d', DB, '-v', 'ON_ERROR_STOP=1'
    ], input=sql, capture_output=True, text=True, timeout=30)
    if result.returncode:
        # psql errors cannot contain user-supplied SQL or secrets here.
        raise RuntimeError('test SQL failed: ' + result.stderr.strip()[-650:])
    return result.stdout.strip()

def uuid_for(run: uuid.UUID, name: str) -> str:
    return str(uuid.uuid5(run, name))

def clean_sql(run: uuid.UUID) -> str:
    ids = {n: uuid_for(run, n) for n in ('owner','editor','viewer','admin','outsider','group_editor','inactive','inactive_group_actor','admin_group','share_group','inactive_group','object')}
    uid = [ids[n] for n in ('owner','editor','viewer','admin','outsider','group_editor','inactive','inactive_group_actor')]
    gid = [ids[n] for n in ('admin_group','share_group','inactive_group')]
    u = ','.join("'%s'::uuid" % x for x in uid)
    g = ','.join("'%s'::uuid" % x for x in gid)
    ob = ids['object']
    return f"""
BEGIN;
DO $$ BEGIN IF current_database() <> '{DB}' THEN RAISE EXCEPTION 'wrong DB'; END IF; END $$;
DELETE FROM ca_studio.object_share WHERE object_type='DATASET' AND object_id='{ob}'::uuid;
DELETE FROM ca_studio.object_owner WHERE object_type='DATASET' AND object_id='{ob}'::uuid;
DELETE FROM ca_studio.object_admin_group WHERE group_id IN ({g});
DELETE FROM ca_identity.user_group_member WHERE user_id IN ({u}) AND group_id IN ({g});
DELETE FROM ca_identity.user_group WHERE group_id IN ({g}) AND group_code LIKE '{PREFIX}%';
DELETE FROM ca_identity.user_account WHERE user_id IN ({u}) AND username LIKE '{PREFIX}%';
COMMIT;
"""

def setup_sql(run: uuid.UUID) -> str:
    ids = {n: uuid_for(run,n) for n in ('owner','editor','viewer','admin','outsider','group_editor','inactive','inactive_group_actor','admin_group','share_group','inactive_group','object')}
    account_names = ('owner','editor','viewer','admin','outsider','group_editor','inactive','inactive_group_actor')
    users = ',\n'.join(f"('{ids[n]}'::uuid, '{PREFIX}{ids[n].replace('-','')}', 'E6D4D test {n}', NULL, {'FALSE' if n=='inactive' else 'TRUE'})" for n in account_names)
    groups = ',\n'.join(f"('{ids[n]}'::uuid, '{PREFIX}{ids[n].replace('-','')}', 'E6D4D test {n}', {'FALSE' if n=='inactive_group' else 'TRUE'})" for n in ('admin_group','share_group','inactive_group'))
    members = ',\n'.join(f"('{ids[user]}'::uuid,'{ids[group]}'::uuid)" for user,group in (('admin','admin_group'),('group_editor','share_group'),('inactive_group_actor','inactive_group')))
    shares = ',\n'.join(f"('DATASET','{ids['object']}'::uuid,'USER','{ids[user]}'::uuid,'{role}')" for user,role in (('editor','EDITOR'),('viewer','VIEWER')))
    shares += f",\n('DATASET','{ids['object']}'::uuid,'GROUP','{ids['share_group']}'::uuid,'EDITOR'),\n('DATASET','{ids['object']}'::uuid,'GROUP','{ids['inactive_group']}'::uuid,'EDITOR')"
    return f"""
BEGIN;
SET LOCAL statement_timeout='10s';
DO $$ BEGIN
 IF current_database() <> '{DB}' THEN RAISE EXCEPTION 'wrong DB'; END IF;
 IF (SELECT count(*) FROM ca_studio.object_owner) < 42 THEN RAISE EXCEPTION 'promoted E6D3B ownership not found'; END IF;
 IF (SELECT count(*) FROM ca_studio.object_admin_group) <> 1 THEN RAISE EXCEPTION 'E6D4C admin mapping missing'; END IF;
END $$;
INSERT INTO ca_identity.user_account(user_id,username,display_name,password_hash,is_active) VALUES {users};
INSERT INTO ca_identity.user_group(group_id,group_code,group_name,is_active) VALUES {groups};
INSERT INTO ca_identity.user_group_member(user_id,group_id) VALUES {members};
INSERT INTO ca_studio.object_admin_group(group_id) VALUES ('{ids['admin_group']}'::uuid);
INSERT INTO ca_studio.object_owner(object_type,object_id,owner_user_id) VALUES ('DATASET','{ids['object']}'::uuid,'{ids['owner']}'::uuid);
INSERT INTO ca_studio.object_share(object_type,object_id,principal_type,principal_id,access_role) VALUES {shares};
COMMIT;
"""

def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument('--cleanup', metavar='RUN_UUID', help='Remove fixtures left by a previous interrupted test')
    args = parser.parse_args()
    if os.environ.get('CORE_IDENTITY_PG_HOST') not in {'localhost','127.0.0.1','::1'} or os.environ.get('CORE_IDENTITY_PG_PORT') != '5433':
        raise SystemExit('STOP: explicitly configure local PostgreSQL host and port 5433')
    if os.environ.get('CORE_IDENTITY_PG_USER') != 'coreanalytics_app' or not os.environ.get('CORE_IDENTITY_PG_PASSWORD'):
        raise SystemExit('STOP: PostgreSQL test application credential required')
    if os.environ.get('CORE_IDENTITY_PG_DATABASE') != DB:
        raise SystemExit('STOP: set CORE_IDENTITY_PG_DATABASE=coreanalytics_c1_test for this ONE process only')
    if args.cleanup:
        run = uuid.UUID(args.cleanup)
        pg(clean_sql(run))
        print('PASS: test fixtures removed for run', run)
        return
    run = uuid.uuid4()
    names = ('owner','editor','viewer','admin','outsider','group_editor','inactive','inactive_group_actor','object')
    ids = {n: uuid_for(run,n) for n in names}
    # Default off, even if shell carries a flag.
    os.environ['STUDIO_OBJECT_ACCESS_PG_READ_ENABLED'] = 'YES_LOCAL_ONLY'
    print('E6-D4D RUN ID:', run, flush=True)
    print('Recovery: CORE_IDENTITY_PG_DATABASE=coreanalytics_c1_test PYTHONPATH=. python tools/e6d4d_repository_integration.py --cleanup '+str(run), flush=True)
    pg(setup_sql(run))
    try:
        from app.services.studio_object_access_pg_read import read_object_access
        from app.services.studio_object_access import AccessError
        obj = ids['object']
        def role(name):
            return read_object_access(ids[name], 'CHECK', 'DATASET', obj)['effective_role']
        for name, expected in (('owner','OWNER'),('editor','EDITOR'),('viewer','VIEWER'),('admin','ADMIN'),('group_editor','EDITOR')):
            got = role(name)
            assert got == expected, (name, got, expected)
            print('PASS:', name, 'role =', got, flush=True)
        for name, expected_code in (('outsider','OBJECT_ACCESS_DENIED'),('inactive','OBJECT_ACCESS_ACTOR_INACTIVE'),('inactive_group_actor','OBJECT_ACCESS_DENIED')):
            try:
                role(name)
            except AccessError as exc:
                assert str(exc) == expected_code, (name,str(exc))
                print('PASS:',name,'denied:',expected_code,flush=True)
            else:
                raise AssertionError(name+' unexpectedly authorized')
        for name, expected_manage, expected_shares in (('owner',True,True),('admin',False,True),('editor',False,False),('viewer',False,False)):
            result = read_object_access(ids[name], 'GET', 'DATASET', obj)
            assert result['can_manage_sharing'] is expected_manage
            assert bool(result['shares']) is expected_shares
            print('PASS:',name,'GET sharing visibility / management',flush=True)
        try:
            read_object_access(ids['owner'], 'GRANT', 'DATASET', obj)
        except AccessError as exc:
            assert str(exc)=='PG_OWNERSHIP_WRITE_DISABLED'
            print('PASS: native mutation denied',flush=True)
        else:
            raise AssertionError('native GRANT unexpectedly allowed')
        print('RESULT: PASS - actual PostgreSQL repository read integration (NOT Flask HTTP)',flush=True)
    finally:
        pg(clean_sql(run))
        print('PASS: committed test fixtures cleaned up',flush=True)

if __name__ == '__main__':
    main()
