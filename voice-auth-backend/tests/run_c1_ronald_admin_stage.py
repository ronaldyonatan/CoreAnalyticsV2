"""Explicit local C1 staging-only administrator activation for 'ronald'.

Usage: python -m tests.run_c1_ronald_admin_stage --apply
       python -m tests.run_c1_ronald_admin_stage --inspect

No production/BEAM access. --apply rehearses in a rolled-back transaction first,
then requires an explicit confirmation before committing a second transaction.
"""
from __future__ import annotations

import argparse
import getpass
import json
import os
from pathlib import Path
from datetime import datetime, timezone

import psycopg

DB = 'coreanalytics_c1_migration_test'
HOST = '127.0.0.1'
PORT = 5433
JOURNAL = Path('c1_private_review/c1_ronald_admin_stage_journal.json')
EXPECTED = {'user_account': 9, 'user_group': 4, 'menu': 11,
            'user_group_member': 4, 'group_menu_access': 19}


def atomic_json(path, record):
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_name(path.name + '.tmp')
    fd = os.open(tmp, os.O_CREAT | os.O_WRONLY | os.O_TRUNC, 0o600)
    try:
        with os.fdopen(fd, 'w', encoding='utf-8') as f:
            json.dump(record, f, indent=2)
            f.write('\n')
            f.flush()
            os.fsync(f.fileno())
        os.replace(tmp, path)
    finally:
        if tmp.exists():
            tmp.unlink()


def check(conn):
    with conn.cursor() as c:
        c.execute('SELECT current_database(), inet_server_addr()::text, current_user')
        db, server_addr, role = c.fetchone()
        assert db == DB and role == 'postgres', 'Wrong database/user'
        # A unix socket is not used: caller connects to loopback explicitly.
        # Docker Desktop forwards the explicit local host:port into the container.
        # Validate both the client target and the actual server container, rather
        # than assuming inet_server_addr() on the server is loopback.
        import ipaddress
        import subprocess
        assert conn.info.host == HOST and int(conn.info.port) == PORT, 'Non-loopback client target'
        proc = subprocess.run(
            ['docker', 'inspect', '--format',
             '{{range .NetworkSettings.Networks}}{{.IPAddress}} {{end}}',
             'postgres-db'], capture_output=True, text=True, timeout=8, check=True)
        docker_ips = {str(ipaddress.ip_address(x)) for x in proc.stdout.split() if x}
        assert docker_ips, 'Docker container IP unavailable'
        assert str(ipaddress.ip_interface(server_addr).ip) in docker_ips, 'Unexpected PostgreSQL server IP'
        mapping = subprocess.run(
            ['docker', 'port', 'postgres-db', '5432'],
            capture_output=True, text=True, timeout=8, check=True)
        assert any(line.strip().endswith(':5433') for line in mapping.stdout.splitlines()), (
            'Unexpected Docker port mapping')
        c.execute('SELECT pg_advisory_xact_lock(130014, 1)')
        actual = {}
        for table in EXPECTED:
            c.execute('SELECT count(*) FROM ca_identity.' + table)
            actual[table] = c.fetchone()[0]
        assert actual == EXPECTED, f'Unexpected baseline counts: {actual}'
        c.execute("SELECT user_id::text, is_active, password_hash IS NOT NULL FROM ca_identity.user_account WHERE lower(username)='ronald'")
        users = c.fetchall()
        assert len(users) == 1, 'Expected exactly one ronald account'
        uid, active, has_hash = users[0]
        assert not active and not has_hash, 'Account state drift; stop'
        c.execute("SELECT group_id::text, is_active FROM ca_identity.user_group WHERE upper(group_code)='ADMIN'")
        groups = c.fetchall()
        assert len(groups) == 1, 'Expected exactly one ADMIN group'
        gid, group_active = groups[0]
        assert not group_active, 'ADMIN group already active; stop'
        c.execute('SELECT user_id::text FROM ca_identity.user_group_member WHERE group_id=%s::uuid', (gid,))
        assert [r[0] for r in c.fetchall()] == [uid], 'ADMIN has members other than ronald'
        c.execute('SELECT group_id::text FROM ca_identity.user_group_member WHERE user_id=%s::uuid', (uid,))
        assert [r[0] for r in c.fetchall()] == [gid], 'ronald has unexpected other group membership'
        c.execute('SELECT count(*) FROM ca_identity.user_account WHERE is_active')
        assert c.fetchone()[0] == 0, 'Other imported users unexpectedly active'
        c.execute('SELECT count(*) FROM ca_identity.user_group WHERE is_active')
        assert c.fetchone()[0] == 0, 'Other imported groups unexpectedly active'
        c.execute('SELECT menu_id::text, menu_code, is_active FROM ca_identity.menu ORDER BY menu_code')
        menus = c.fetchall()
        assert len(menus) == 11 and all(not x[2] for x in menus), 'Unexpected menu state'
        c.execute('''SELECT menu_id::text, can_view, can_create, can_edit, can_delete
                     FROM ca_identity.group_menu_access WHERE group_id=%s::uuid''', (gid,))
        existing = c.fetchall()
        assert all(r[1] and not any(r[2:]) for r in existing), 'Unexpected ADMIN grant: expected view-only; stop'
        assert len(existing) == 8, 'Expected 8 existing ADMIN view grants'
        ids = {m[0] for m in menus}
        assert all(r[0] in ids for r in existing), 'Unexpected ADMIN menu grant'
        c.execute("SELECT count(*) FROM pg_trigger t JOIN pg_class r ON r.oid=t.tgrelid JOIN pg_namespace n ON n.oid=r.relnamespace WHERE n.nspname='ca_identity' AND NOT t.tgisinternal AND t.tgenabled='O'")
        assert c.fetchone()[0] >= 8, 'Expected 8 enabled security triggers'
        return {'user_id': uid, 'group_id': gid, 'menu_ids': [m[0] for m in menus],
                'menu_codes': [m[1] for m in menus], 'existing_grants': [
                    {'menu_id': r[0], 'can_view': r[1], 'can_create': r[2],
                     'can_edit': r[3], 'can_delete': r[4]} for r in existing],
                'baseline': actual}


def mutate(conn, state):
    with conn.cursor() as c:
        c.execute('UPDATE ca_identity.user_account SET is_active=true, updated_at=(clock_timestamp() AT TIME ZONE %s) WHERE user_id=%s::uuid AND NOT is_active', ('Asia/Jakarta',state['user_id']))
        assert c.rowcount == 1
        c.execute('UPDATE ca_identity.user_group SET is_active=true, updated_at=(clock_timestamp() AT TIME ZONE %s), updated_by=%s WHERE group_id=%s::uuid AND NOT is_active', ('Asia/Jakarta','c1_admin_staging',state['group_id']))
        assert c.rowcount == 1
        c.execute('UPDATE ca_identity.menu SET is_active=true WHERE NOT is_active')
        assert c.rowcount == 11
        # Menu access only: preserve existing view grants, enable view on 3 missing
        # menus. GROUP_MANAGEMENT requires can_edit in the existing native adapter.
        for mid, code in zip(state['menu_ids'], state['menu_codes']):
            edit_group = (code == 'GROUP_MANAGEMENT')
            c.execute('''INSERT INTO ca_identity.group_menu_access
                        (group_id, menu_id, can_view, can_create, can_edit, can_delete, created_by)
                        VALUES (%s::uuid,%s::uuid,true,false,%s,false,%s)
                        ON CONFLICT (group_id,menu_id) DO UPDATE
                        SET can_view=true, can_edit=EXCLUDED.can_edit,
                            updated_at=(clock_timestamp() AT TIME ZONE 'Asia/Jakarta'), updated_by=EXCLUDED.created_by''',
                      (state['group_id'], mid, edit_group, 'c1_admin_staging'))
        c.execute('''SELECT m.menu_code, a.can_view, a.can_create, a.can_edit, a.can_delete
                     FROM ca_identity.group_menu_access a
                     JOIN ca_identity.menu m ON m.menu_id=a.menu_id
                     WHERE a.group_id=%s::uuid''', (state['group_id'],))
        granted = c.fetchall()
        assert len(granted) == 11
        assert all(v and not cr and not de and ed == (code == 'GROUP_MANAGEMENT')
                   for code,v,cr,ed,de in granted)
        c.execute("SELECT count(*) FROM ca_identity.user_account WHERE is_active")
        assert c.fetchone()[0] == 1
        c.execute('SELECT count(*) FROM ca_identity.user_group WHERE is_active')
        assert c.fetchone()[0] == 1
        c.execute('SELECT count(*) FROM ca_identity.menu WHERE is_active')
        assert c.fetchone()[0] == 11


def main():
    ap = argparse.ArgumentParser()
    mode = ap.add_mutually_exclusive_group(required=True)
    mode.add_argument('--inspect', action='store_true')
    mode.add_argument('--apply', action='store_true')
    ap.add_argument('--host', default=HOST)
    ap.add_argument('--port', type=int, default=PORT)
    ap.add_argument('--user', default='postgres')
    a = ap.parse_args()
    if (a.host, a.port, a.user) != (HOST,PORT,'postgres'):
        ap.error('Exact local 127.0.0.1:5433 / postgres required')
    if JOURNAL.exists():
        raise SystemExit(f'STOP: existing stage journal {JOURNAL}. Review it before proceeding.')
    pwd = getpass.getpass('PostgreSQL CLEAN STAGING admin password: ')
    kw = dict(host=HOST,port=PORT,dbname=DB,user='postgres',password=pwd,
              connect_timeout=5, options='-c statement_timeout=12000 -c lock_timeout=3000')
    # First pass always rollback.
    with psycopg.connect(**kw) as conn:
        state = check(conn)
        mutate(conn,state)
        conn.rollback()
    # Check rollback independently.
    with psycopg.connect(**kw) as conn:
        again = check(conn)
        assert again == state
        conn.rollback()
    print(json.dumps({'status':'PASS_C1_RONALD_ADMIN_REHEARSAL_ROLLBACK',
                      'database': DB, 'target_user':'ronald','admin_group_members':1,
                      'menus_to_activate':11,'admin_view_grants_total':11,'group_management_edit':True,
                      'persistent_changes':False,'password_login_ready':False,
                      'data_studio_owner_override_verified':False},indent=2))
    if not a.apply:
        return
    response = input('Type exactly ACTIVATE RONALD ADMIN C1 STAGING to COMMIT: ')
    if response != 'ACTIVATE RONALD ADMIN C1 STAGING':
        raise SystemExit('No changes committed; confirmation rejected.')
    # Record the before state before opening committed write transaction.
    journal = {'status':'prepared','database':DB,'created_utc':datetime.now(timezone.utc).isoformat(),
               'state_before':state,'action':'ronald_admin_stage','password_login_ready':False,
               'production_modified':False}
    atomic_json(JOURNAL,journal)
    with psycopg.connect(**kw) as conn:
        actual = check(conn)
        assert actual == state, 'Database state changed since rehearsal'
        mutate(conn,actual)
        conn.commit()
    # Independent verification of committed state.
    with psycopg.connect(**kw) as conn:
        with conn.cursor() as c:
            c.execute('SELECT current_database()')
            assert c.fetchone()[0] == DB
            c.execute("SELECT is_active, password_hash IS NOT NULL FROM ca_identity.user_account WHERE lower(username)='ronald'")
            assert c.fetchone() == (True, False)
            c.execute("SELECT is_active FROM ca_identity.user_group WHERE group_code='ADMIN'")
            assert c.fetchone()[0] is True
            c.execute('SELECT count(*) FROM ca_identity.menu WHERE is_active')
            assert c.fetchone()[0] == 11
            c.execute('''SELECT m.menu_code,a.can_view,a.can_create,a.can_edit,a.can_delete
                         FROM ca_identity.group_menu_access a
                         JOIN ca_identity.menu m ON m.menu_id=a.menu_id
                         WHERE a.group_id=%s::uuid''',(state['group_id'],))
            rows = c.fetchall()
            assert len(rows) == 11
            assert all(v and not cr and not de and ed == (code == 'GROUP_MANAGEMENT')
                       for code,v,cr,ed,de in rows)
            c.execute('SELECT count(*) FROM ca_identity.user_account WHERE is_active')
            assert c.fetchone()[0] == 1
            c.execute('SELECT count(*) FROM ca_identity.user_group WHERE is_active')
            assert c.fetchone()[0] == 1
        conn.rollback()
    journal['status']='applied_verified'
    atomic_json(JOURNAL,journal)
    print(json.dumps({'status':'PASS_C1_RONALD_ADMIN_STAGING_APPLIED',
                      'database':DB, 'target_user':'ronald', 'admin_view_menus':11,'group_management_edit':True,'all_menu_crud_granted':False,
                      'other_users_activated':0,'password_login_ready':False,
                      'data_studio_owner_override_verified':False,
                      'journal':str(JOURNAL), 'production_modified':False,
                      'beam_modified':False, 'cutover_allowed':False},indent=2))


if __name__ == '__main__':
    main()
