"""Isolated C1 test-only real LOGIN integration. Commits disposable fixtures; cleans in finally.

Unlike rollback-only tests, this creates real LOGIN/NOLOGIN roles and committed
fixtures temporarily. Run only when coreanalytics_c1_test is otherwise idle.
NEVER run on production. Never print the generated login password.
"""
from __future__ import annotations

import argparse
import getpass
import hashlib
import os
import secrets
import sys
import uuid
from pathlib import Path
from unittest.mock import patch

DB = 'coreanalytics_c1_test'
SCHEMA = 'ca_identity'


def run(host: str, port: int, admin_user: str) -> None:
    if host not in ('127.0.0.1', 'localhost', '::1') or not 1 <= port <= 65535:
        raise RuntimeError('STOP: only local PostgreSQL connection allowed')
    import psycopg
    from psycopg.rows import dict_row
    from psycopg import sql

    admin_password = getpass.getpass(f'PostgreSQL C1 TEST administrator password ({admin_user}): ')
    suffix = uuid.uuid4().hex[:12]
    runtime = 'c1_gr_runtime_' + suffix
    login = 'c1_gr_login_' + suffix
    login_secret = secrets.token_urlsafe(40)
    code_prefix = 'C1_LOGIN_' + suffix.upper() + '_'
    actor_username = 'c1_login_actor_' + suffix
    target_username = 'c1_login_target_' + suffix
    menu_code = 'GROUP_MANAGEMENT'
    actor = target = session = admin_gid = menu_id = new_gid = None
    fixture_committed = False
    bootstrap_committed = False
    admin = None
    failures = []

    def connect(username, password):
        return psycopg.connect(host=host, port=port, dbname=DB, user=username,
                               password=password, row_factory=dict_row, connect_timeout=5,
                               options='-c statement_timeout=12000 -c lock_timeout=3000')

    try:
        admin = connect(admin_user, admin_password)
        info = admin.execute('SELECT current_database() AS db, current_user AS role').fetchone()
        if info['db'] != DB or not admin.execute(
                'SELECT rolsuper FROM pg_roles WHERE rolname=current_user').fetchone()['rolsuper']:
            raise RuntimeError('STOP: expected test DB and administrator')
        triggers = admin.execute('''SELECT count(*) AS n FROM pg_trigger t
          JOIN pg_class c ON c.oid=t.tgrelid JOIN pg_namespace n ON n.oid=c.relnamespace
          WHERE n.nspname='ca_identity' AND c.relname IN
          ('user_group','user_group_member','group_menu_access','menu')
          AND t.tgname IN ('trg_c1_auth_write_barrier','trg_c1_auth_truncate_barrier')
          AND NOT t.tgisinternal AND t.tgenabled <> 'D' ''').fetchone()['n']
        if triggers != 8:
            raise RuntimeError('STOP: expected eight active C1 authorization triggers')
        if admin.execute("SELECT 1 FROM ca_identity.menu WHERE lower(menu_code)='group_management'").fetchone():
            raise RuntimeError('STOP: GROUP_MANAGEMENT already present in test DB')
        admin.execute('SELECT pg_advisory_xact_lock(130014, 1)')
        # PG16 syntax, role names generated from UUID only; password passed as SQL value.
        admin.execute(sql.SQL('CREATE ROLE {} NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION').format(
            sql.Identifier(runtime)))
        admin.execute(sql.SQL('CREATE ROLE {} LOGIN INHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION CONNECTION LIMIT 2 PASSWORD {}').format(
            sql.Identifier(login), sql.Literal(login_secret)))
        # Replace fixed-time expiry with DB-clock bounded expiry (SQL safe, 20 min).
        admin.execute(sql.SQL('ALTER ROLE {} VALID UNTIL {}').format(sql.Identifier(login),
            sql.Literal((admin.execute('SELECT now() + interval \'20 minutes\' AS t').fetchone()['t']).isoformat())))
        admin.execute(sql.SQL('GRANT {} TO {} WITH INHERIT TRUE, SET FALSE').format(
            sql.Identifier(runtime), sql.Identifier(login)))
        admin.execute(sql.SQL('GRANT CONNECT ON DATABASE {} TO {}').format(sql.Identifier(DB), sql.Identifier(login)))
        admin.execute(sql.SQL('GRANT USAGE ON SCHEMA ca_identity TO {}').format(sql.Identifier(runtime)))
        admin.execute(sql.SQL('GRANT SELECT ON ca_identity.user_account, ca_identity.user_session, ca_identity.user_group, ca_identity.user_group_member, ca_identity.group_menu_access, ca_identity.menu TO {}').format(sql.Identifier(runtime)))
        admin.execute(sql.SQL('GRANT UPDATE (updated_at) ON ca_identity.user_account TO {}').format(sql.Identifier(runtime)))
        admin.execute(sql.SQL('GRANT UPDATE (last_activity_at) ON ca_identity.user_session TO {}').format(sql.Identifier(runtime)))
        admin.execute(sql.SQL('GRANT INSERT, UPDATE ON ca_identity.user_group TO {}').format(sql.Identifier(runtime)))
        admin.execute(sql.SQL('GRANT INSERT, DELETE ON ca_identity.user_group_member TO {}').format(sql.Identifier(runtime)))
        admin.execute(sql.SQL('GRANT INSERT, UPDATE, DELETE ON ca_identity.group_menu_access TO {}').format(sql.Identifier(runtime)))
        admin.execute(sql.SQL('GRANT INSERT ON ca_identity.activity_event TO {}').format(sql.Identifier(runtime)))
        actor = admin.execute('''INSERT INTO ca_identity.user_account(username,display_name,is_active,is_locked)
            VALUES (%s,'Disposable C1 LOGIN actor',true,false) RETURNING user_id::text AS id''', (actor_username,)).fetchone()['id']
        target = admin.execute('''INSERT INTO ca_identity.user_account(username,display_name,is_active,is_locked)
            VALUES (%s,'Disposable C1 LOGIN target',true,false) RETURNING user_id::text AS id''', (target_username,)).fetchone()['id']
        tok = secrets.token_urlsafe(48)
        session = admin.execute('''INSERT INTO ca_identity.user_session(user_id,session_token_hash,auth_method,expires_at)
            VALUES (%s::uuid,%s,'PASSWORD',(clock_timestamp() AT TIME ZONE 'Asia/Jakarta') + interval '15 minutes')
            RETURNING session_id::text AS id''', (actor, hashlib.sha256(tok.encode('ascii')).hexdigest())).fetchone()['id']
        admin_gid = admin.execute('''INSERT INTO ca_identity.user_group(group_code,group_name,created_by)
            VALUES (%s,'Disposable C1 LOGIN admin group',%s::uuid) RETURNING group_id::text AS id''',
            (code_prefix + 'ADMIN',actor)).fetchone()['id']
        menu_id = admin.execute('''INSERT INTO ca_identity.menu(menu_code,menu_name,route_key)
            VALUES ('GROUP_MANAGEMENT','Disposable C1 LOGIN group menu',%s) RETURNING menu_id::text AS id''',
            ('c1_login_' + suffix,)).fetchone()['id']
        admin.execute('INSERT INTO ca_identity.user_group_member(user_id,group_id) VALUES (%s::uuid,%s::uuid)', (actor,admin_gid))
        admin.execute('INSERT INTO ca_identity.group_menu_access(group_id,menu_id,can_view,can_edit) VALUES (%s::uuid,%s::uuid,true,true)',(admin_gid,menu_id))
        admin.commit()
        fixture_committed = True
        bootstrap_committed = True
        print('PASS: disposable LOGIN and NOLOGIN roles + fixtures committed to test DB')
        print('TEST MARKER:', suffix)

        root = Path(__file__).resolve().parents[1]
        sys.path.insert(0, str(root))
        from app.services.management_pg_group_candidate import GroupCandidatePgAdapter
        from app.services.management_pg_group_read_candidate import GroupPgReadCandidate, can_read_group_management
        from app.services.management_pg_group_test_session_verifier import verify_pg_test_session
        # Dedicated test-only environment. No .env written, no live service changed.
        env = dict(CORE_C1_GROUP_CANDIDATE='YES_LOCAL_TEST_ONLY', CORE_C1_GROUP_PG_HOST=host,
                   CORE_C1_GROUP_PG_PORT=str(port), CORE_C1_GROUP_PG_DATABASE=DB,
                   CORE_C1_GROUP_PG_USER=login, CORE_C1_GROUP_PG_PASSWORD=login_secret)
        with patch.dict(os.environ, env):
            with connect(login, login_secret) as probe:
                identity = probe.execute('SELECT current_user AS role, session_user AS session_role, current_database() AS db').fetchone()
                assert identity['role'] == identity['session_role'] == login and identity['db'] == DB
                assert not probe.execute('SELECT rolsuper FROM pg_roles WHERE rolname=current_user').fetchone()['rolsuper']
                assert not probe.execute("SELECT has_table_privilege(current_user,'ca_identity.user_account','UPDATE') AS ok").fetchone()['ok']
                assert probe.execute("SELECT has_column_privilege(current_user,'ca_identity.user_account','updated_at','UPDATE') AS ok").fetchone()['ok']
                assert not probe.execute("SELECT has_table_privilege(current_user,'ca_identity.activity_event','SELECT') AS ok").fetchone()['ok']
                print('PASS: authentic LOGIN connection; minimal inherited privileges and no audit SELECT')
            ident = verify_pg_test_session('pg.' + tok)
            assert ident and ident['user_id'] == actor and ident['session_id'] == session and ident['database'] == DB, ident
            assert can_read_group_management(actor, session)
            print('PASS: verifier and READ authorization via real LOGIN connection')

            adapter = GroupCandidatePgAdapter()
            created = adapter.create_group(group_code=code_prefix+'NEW', group_name='Disposable C1 real login',actor_id=actor,session_id=session)
            assert created['data'][0]['code'] == 'GROUP_CREATED', created
            new_gid = created['data'][0]['group_id']
            assert adapter.update_group(group_id=new_gid,group_name='C1 real login updated',description='test',actor_id=actor,session_id=session)['data'][0]['code'] == 'GROUP_UPDATED'
            assert adapter.set_group_active(group_id=new_gid,is_active=False,actor_id=actor,session_id=session)['data'][0]['code'] == 'GROUP_STATUS_UPDATED'
            assert adapter.save_user_groups(user_id=target,group_ids=[new_gid],actor_id=actor,session_id=session)['data'][0]['group_count'] == 1
            assert adapter.save_group_menus(group_id=new_gid,menu_ids=[menu_id],actor_id=actor,session_id=session)['data'][0]['menu_count'] == 1
            print('PASS: all five adapter operations on independent committed LOGIN connections')

            read = GroupPgReadCandidate(actor, session)
            detail = read.get_group(new_gid)['data'][0]
            assert detail['group_name'] == 'C1 real login updated' and detail['is_active'] is False, detail
            menu_rows = read.get_group_menus(new_gid)['data']
            assert any(x.get('menu_id') == menu_id and x.get('can_view') for x in menu_rows), menu_rows
            assert any(x.get('group_id') == new_gid for x in read.list_groups(search=code_prefix)['data'])
            print('PASS: separate READ connection sees committed group, membership and menu')

            with connect(login,login_secret) as probe:
                assert not probe.execute("SELECT has_table_privilege(current_user,'ca_identity.menu','UPDATE') AS ok").fetchone()['ok']
                probe.execute('SAVEPOINT forbidden')
                try:
                    probe.execute('UPDATE ca_identity.user_account SET is_active=false WHERE user_id=%s::uuid',(actor,))
                except psycopg.errors.InsufficientPrivilege:
                    probe.execute('ROLLBACK TO SAVEPOINT forbidden')
                else:
                    raise AssertionError('STOP: forbidden user update succeeded')
            print('PASS: unauthorized user-account mutation denied to real LOGIN (42501)')
            # Administrator checks audit; LOGIN has no audit SELECT.
            audit_count = admin.execute('''SELECT count(*) AS n FROM ca_identity.activity_event
                WHERE user_id=%s::uuid AND session_id=%s::uuid AND module='GROUP_MANAGEMENT' ''',(actor,session)).fetchone()['n']
            assert audit_count == 5, audit_count
            admin.rollback()
            print('PASS: 5 committed audit rows visible to independent admin connection')
    finally:
        if admin is not None:
            try:
                admin.rollback()
                if fixture_committed:
                    # Order: audit -> relationships -> groups -> menu -> session -> accounts.
                    # Every delete is scoped to exact UUIDs assigned to THIS invocation.
                    admin.execute('SELECT pg_advisory_xact_lock(130014,1)')
                    admin.execute('DELETE FROM ca_identity.activity_event WHERE user_id=%s::uuid AND session_id=%s::uuid',(actor,session))
                    if new_gid:
                        admin.execute('DELETE FROM ca_identity.group_menu_access WHERE group_id=%s::uuid',(new_gid,))
                        admin.execute('DELETE FROM ca_identity.user_group_member WHERE group_id=%s::uuid',(new_gid,))
                    admin.execute('DELETE FROM ca_identity.group_menu_access WHERE group_id=%s::uuid AND menu_id=%s::uuid',(admin_gid,menu_id))
                    admin.execute('DELETE FROM ca_identity.user_group_member WHERE user_id=ANY(%s::uuid[])',( [actor,target],))
                    if new_gid:
                        admin.execute('DELETE FROM ca_identity.user_group WHERE group_id=%s::uuid AND group_code=%s',(new_gid,code_prefix+'NEW'))
                    admin.execute('DELETE FROM ca_identity.user_group WHERE group_id=%s::uuid AND group_code=%s',(admin_gid,code_prefix+'ADMIN'))
                    admin.execute('DELETE FROM ca_identity.menu WHERE menu_id=%s::uuid AND menu_code=%s',(menu_id,menu_code))
                    admin.execute('DELETE FROM ca_identity.user_session WHERE session_id=%s::uuid AND user_id=%s::uuid',(session,actor))
                    admin.execute('DELETE FROM ca_identity.user_account WHERE user_id=ANY(%s::uuid[]) AND username IN (%s,%s)',([actor,target],actor_username,target_username))
                    admin.commit()
                    print('PASS: committed disposable fixture cleanup completed')
                # Revoke grants safely before DROP ROLE; never touch other named roles.
                if bootstrap_committed:
                    admin.execute(sql.SQL('REVOKE {} FROM {}').format(sql.Identifier(runtime),sql.Identifier(login)))
                    admin.execute(sql.SQL('DROP OWNED BY {}').format(sql.Identifier(login)))
                    admin.execute(sql.SQL('DROP OWNED BY {}').format(sql.Identifier(runtime)))
                    admin.execute(sql.SQL('DROP ROLE {}').format(sql.Identifier(login)))
                    admin.execute(sql.SQL('DROP ROLE {}').format(sql.Identifier(runtime)))
                    admin.commit()
                # Independent verification of roles and fixture marker.
                remaining = admin.execute('''SELECT count(*) AS n FROM pg_roles WHERE rolname IN (%s,%s)''',(runtime,login)).fetchone()['n']
                user_left = admin.execute('SELECT count(*) AS n FROM ca_identity.user_account WHERE username IN (%s,%s)',(actor_username,target_username)).fetchone()['n']
                group_left = admin.execute('SELECT count(*) AS n FROM ca_identity.user_group WHERE group_code LIKE %s',(code_prefix+'%',)).fetchone()['n']
                menu_left = admin.execute('SELECT count(*) AS n FROM ca_identity.menu WHERE route_key=%s',('c1_login_'+suffix,)).fetchone()['n']
                audit_left = admin.execute('SELECT count(*) AS n FROM ca_identity.activity_event WHERE user_id=%s::uuid',(actor,)).fetchone()['n'] if actor else 0
                assert (remaining,user_left,group_left,menu_left,audit_left) == (0,0,0,0,0),(remaining,user_left,group_left,menu_left,audit_left)
                print('PASS: independent cleanup verification; no test roles, fixtures, or audit remain')
                admin.rollback()
            except Exception as exc:
                admin.rollback()
                print('CLEANUP FAILED — TEST-ONLY artifacts may remain. Marker:',suffix,
                      'actor:',actor,'target:',target,'session:',session,
                      'admin_group:',admin_gid,'group:',new_gid,'menu:',menu_id,file=sys.stderr)
                failures.append(exc)
            finally:
                admin.close()
        if failures:
            raise RuntimeError('CLEANUP FAILED; stop testing and inspect exact test marker') from failures[0]


if __name__ == '__main__':
    p=argparse.ArgumentParser()
    p.add_argument('--host',default='127.0.0.1')
    p.add_argument('--port',type=int,default=5432)
    p.add_argument('--user',default='postgres')
    a=p.parse_args()
    run(a.host,a.port,a.user)
