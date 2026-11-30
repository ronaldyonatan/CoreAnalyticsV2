"""One-transaction Flask in-process HTTP and adapter integration test; requires psycopg 3.

Connects as a PostgreSQL administrator to *coreanalytics_c1_migration_test* only, creates
an ephemeral NOLOGIN test role with minimum grants, sets that role, exercises
all five methods against uncommitted fixtures, then ROLLBACK in finally.
Verifies all staging counts independently after ROLLBACK.
No application .env changes, no external HTTP listener, no persistent roles or grants.

Run inside the existing PostgreSQL container network namespace or with an
explicit local port-forward to that same test database. Never run on prod.
"""
from __future__ import annotations

import argparse
import getpass
import hashlib
import os
import sys
import uuid
import json
from contextlib import contextmanager
from pathlib import Path
from unittest.mock import patch


def run(host: str, port: int, user: str) -> None:
    if host not in ("127.0.0.1", "localhost", "::1") or port != 5433 or user != "postgres":
        raise RuntimeError("STOP: only local connection allowed")
    password = getpass.getpass(f"PostgreSQL TEST administrator password ({user}): ")
    import psycopg
    from psycopg.rows import dict_row

    # Exact Clean Staging database only; never a supplied DSN.
    conn = psycopg.connect(host=host, port=port, dbname="coreanalytics_c1_migration_test",
                           user=user, password=password, row_factory=dict_row,
                           connect_timeout=5)
    baseline = None
    role = None
    tag = None
    passed = []
    try:
        conn.execute("SET LOCAL lock_timeout = '3s'")
        conn.execute("SET LOCAL statement_timeout = '20s'")
        info = conn.execute("SELECT current_database() AS db, current_user AS role").fetchone()
        if info['db'] != 'coreanalytics_c1_migration_test':
            raise RuntimeError("STOP: not the exact test database")
        if not conn.execute("SELECT rolsuper FROM pg_roles WHERE rolname=current_user").fetchone()['rolsuper']:
            raise RuntimeError("STOP: fixture bootstrap requires an administrator")
        table_count = conn.execute("""
            SELECT count(*) AS n FROM pg_trigger t JOIN pg_class c ON c.oid=t.tgrelid
            JOIN pg_namespace ns ON ns.oid=c.relnamespace
            WHERE ns.nspname='ca_identity' AND c.relname IN
            ('user_group','user_group_member','group_menu_access','menu')
            AND t.tgname IN ('trg_c1_auth_write_barrier','trg_c1_auth_truncate_barrier')
            AND NOT t.tgisinternal AND t.tgenabled <> 'D'
        """).fetchone()['n']
        if table_count != 8:
            raise RuntimeError("STOP: expected 8 active authorization barrier triggers")
        # Existing imported menu must remain inactive in the baseline.
        menu_rows = conn.execute("SELECT menu_id::text AS id, is_active FROM ca_identity.menu WHERE menu_code='GROUP_MANAGEMENT'").fetchall()
        if len(menu_rows) != 1 or menu_rows[0]['is_active'] is not False:
            raise RuntimeError('STOP: expected exactly one INACTIVE GROUP_MANAGEMENT menu')
        existing_menu_id = menu_rows[0]['id']
        tables = ('activity_event','e7a2_voice_profile_candidate','e7a2_voice_sample_candidate',
                  'group_menu_access','login_event','menu','password_reset_token','user_account',
                  'user_group','user_group_member','user_session','voice_auth_event','voice_profile','voice_sample')
        expected = {'user_account':9,'user_group':4,'menu':11,'user_group_member':4,'group_menu_access':19}
        # An independent baseline snapshot will be compared after rollback.
        baseline = {t:conn.execute(f'SELECT count(*) AS n FROM ca_identity.{t}').fetchone()['n'] for t in tables}
        if any(baseline[t] != expected.get(t,0) for t in tables):
            raise RuntimeError('STOP: staging baseline differs from committed import')
        if conn.execute('SELECT count(*) AS n FROM ca_identity.user_account WHERE is_active OR password_hash IS NOT NULL').fetchone()['n'] != 0:
            raise RuntimeError('STOP: imported identities must stay inactive')
        if conn.execute('SELECT count(*) AS n FROM ca_identity.group_menu_access WHERE can_create OR can_edit OR can_delete').fetchone()['n'] != 0:
            raise RuntimeError('STOP: imported permissions must be view-only')
        # Hold locks to prevent concurrent writes while comparing the baseline.
        conn.execute("""LOCK TABLE ca_identity.user_account, ca_identity.user_group,
                       ca_identity.user_group_member, ca_identity.group_menu_access,
                       ca_identity.menu IN SHARE ROW EXCLUSIVE MODE""")
        print('PASS: clean-staging baseline and safety gates')
        role = "c1_group_it_" + uuid.uuid4().hex[:12]
        # Role identifier is generated exclusively from UUID hex, never user-controlled.
        conn.execute(f'CREATE ROLE "{role}" NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOINHERIT')
        conn.execute(f'GRANT USAGE ON SCHEMA ca_identity TO "{role}"')
        conn.execute(f'''GRANT SELECT ON ca_identity.user_account, ca_identity.user_session,
            ca_identity.user_group, ca_identity.user_group_member, ca_identity.group_menu_access,
            ca_identity.menu, ca_identity.activity_event TO "{role}"''')
        conn.execute(f'GRANT UPDATE (updated_at) ON ca_identity.user_account TO "{role}"')
        conn.execute(f'GRANT UPDATE (last_activity_at) ON ca_identity.user_session TO "{role}"')
        conn.execute(f'GRANT INSERT, UPDATE ON ca_identity.user_group TO "{role}"')
        conn.execute(f'GRANT INSERT, DELETE ON ca_identity.user_group_member TO "{role}"')
        conn.execute(f'GRANT INSERT, UPDATE, DELETE ON ca_identity.group_menu_access TO "{role}"')
        conn.execute(f'GRANT INSERT ON ca_identity.activity_event TO "{role}"')

        tag = uuid.uuid4().hex[:16]
        actor = conn.execute("""
            INSERT INTO ca_identity.user_account(username,display_name,is_active,is_locked)
            VALUES (%s,'C1 temporary actor',true,false) RETURNING user_id::text AS id
        """, ('c1_it_actor_'+tag,)).fetchone()['id']
        target = conn.execute("""
            INSERT INTO ca_identity.user_account(username,display_name,is_active,is_locked)
            VALUES (%s,'C1 temporary target',true,false) RETURNING user_id::text AS id
        """, ('c1_it_target_'+tag,)).fetchone()['id']
        raw_session_token = uuid.uuid4().hex + uuid.uuid4().hex
        session = conn.execute("""
            INSERT INTO ca_identity.user_session(user_id, session_token_hash,auth_method,expires_at)
            VALUES (%s::uuid,%s,'PASSWORD', (clock_timestamp() AT TIME ZONE 'Asia/Jakarta') + interval '15 minutes')
            RETURNING session_id::text AS id
        """, (actor, hashlib.sha256(raw_session_token.encode('ascii')).hexdigest())).fetchone()['id']
        admin_group = conn.execute("""
            INSERT INTO ca_identity.user_group(group_code,group_name)
            VALUES (%s,'C1 temporary permission group') RETURNING group_id::text AS id
        """, ('C1_IT_ADMIN_'+tag.upper(),)).fetchone()['id']
        # Activate the EXISTING imported menu in the rollback-only transaction.
        menu = existing_menu_id
        conn.execute('UPDATE ca_identity.menu SET is_active=TRUE WHERE menu_id=%s::uuid', (menu,))
        conn.execute("INSERT INTO ca_identity.user_group_member(user_id,group_id) VALUES (%s::uuid,%s::uuid)", (actor,admin_group))
        conn.execute("""INSERT INTO ca_identity.group_menu_access(group_id,menu_id,can_view,can_edit)
                        VALUES (%s::uuid,%s::uuid,true,true)""", (admin_group,menu))
        conn.execute(f'SET LOCAL ROLE "{role}"')
        if conn.execute("SELECT current_user AS name").fetchone()['name'] != role:
            raise AssertionError("Role switch failed")

        root = Path(__file__).resolve().parents[1]
        sys.path.insert(0, str(root))
        from app.services import management_pg_group_candidate as candidate
        from app.services.management_pg_group_test_session_verifier import verify_pg_test_session

        @contextmanager
        def existing_transaction():
            # All adapter requests share the rollback-only test transaction.
            yield conn

        adapter = candidate.GroupCandidatePgAdapter()
        with patch.object(candidate, '_connection', existing_transaction):
            # The session verifier must identify the same guarded database.
            ident = verify_pg_test_session('pg.' + raw_session_token)
            assert isinstance(ident, dict) and ident['database'] == 'coreanalytics_c1_migration_test'
            assert ident['user_id'] == actor and ident['session_id'] == session
            assert verify_pg_test_session('pg.' + 'A' * 64) is None
            print('PASS: session verifier positive + invalid-token negative')
            passed.append('session_verifier')
            def permitted_column(table, col):
                return conn.execute('SELECT has_column_privilege(current_user,%s,%s,%s) AS ok',
                                    ('ca_identity.' + table, col, 'UPDATE')).fetchone()['ok']

            assert permitted_column('user_account', 'updated_at')
            assert permitted_column('user_session', 'last_activity_at')
            assert not permitted_column('user_account', 'is_active')
            assert not permitted_column('user_session', 'revoked_at')
            assert not conn.execute("SELECT has_table_privilege(current_user,'ca_identity.menu','UPDATE') AS ok").fetchone()['ok']
            assert not conn.execute("SELECT has_table_privilege(current_user,'ca_identity.user_group','DELETE') AS ok").fetchone()['ok']
            print('PASS: restricted column UPDATE grants and forbidden table grants')

            # Lock *real* actor/session rows, not LIMIT 0 (which locks none).
            assert conn.execute('''SELECT 1 FROM ca_identity.user_account
                WHERE user_id=%s::uuid FOR NO KEY UPDATE''', (actor,)).fetchone()
            assert conn.execute('''SELECT 1 FROM ca_identity.user_session
                WHERE session_id=%s::uuid FOR NO KEY UPDATE''', (session,)).fetchone()
            print('PASS: real actor and session row locks with column-level UPDATE')

            created = adapter.create_group(group_code='C1_MIN_NEW_'+tag.upper(),
                                           group_name='C1 minimum privilege test',
                                           actor_id=actor, session_id=session)
            assert created['data'][0]['code'] == 'GROUP_CREATED', created
            gid = created['data'][0]['group_id']
            print('PASS: create_group'); passed.append('create_group')
            edited = adapter.update_group(group_id=gid, group_name='C1 minimal updated',
                                          description='role test', actor_id=actor, session_id=session)
            assert edited['data'][0]['code'] == 'GROUP_UPDATED', edited
            print('PASS: update_group'); passed.append('update_group')
            toggled = adapter.set_group_active(group_id=gid, is_active=False,
                                               actor_id=actor, session_id=session)
            assert toggled['data'][0]['code'] == 'GROUP_STATUS_UPDATED', toggled
            print('PASS: set_group_active'); passed.append('set_group_active')
            assigned = adapter.save_user_groups(user_id=target, group_ids=[gid],
                                                actor_id=actor, session_id=session)
            assert assigned['data'][0]['group_count'] == 1, assigned
            print('PASS: save_user_groups'); passed.append('save_user_groups')
            menus = adapter.save_group_menus(group_id=gid, menu_ids=[menu],
                                             actor_id=actor, session_id=session)
            assert menus['data'][0]['menu_count'] == 1, menus
            print('PASS: save_group_menus'); passed.append('save_group_menus')
            count = conn.execute('''SELECT count(*) AS n FROM ca_identity.activity_event
                WHERE user_id=%s::uuid AND session_id=%s::uuid
                  AND module='GROUP_MANAGEMENT' ''', (actor, session)).fetchone()['n']
            assert count == 5, count
            print('PASS: five atomic audit INSERTs')

            from app.services import management_pg_group_read_candidate as read_candidate
            with patch.object(read_candidate, '_read_conn', existing_transaction):
                # The adapter's permission check also exercises the same real user/session locks.
                assert read_candidate.can_read_group_management(actor, session)
                print('PASS: real group READ permission under restricted role'); passed.append('read_permission')

                # In-process HTTP integration with REAL Flask blueprint, session token hash,
                # CSRF implementation, RBAC queries and native write adapter. The adapter
                # connections share one rollback-only PostgreSQL transaction (not a real
                # independent LOGIN connection or a running HTTP server).
                from flask import Flask
                from types import ModuleType
                import secrets
                fake_voice = ModuleType('app.services.speaker_engine')
                class VoiceForbidden:
                    def __getattr__(self, key):
                        raise RuntimeError('STOP: voice engine invoked during C1 HTTP test')
                fake_voice.speaker_engine = VoiceForbidden()
                # The package has already imported the C1 service modules.
                with patch.dict(sys.modules, {'app.services.speaker_engine': fake_voice}):
                    from app.routes import management_api as management_http
                from app.services import session_security

                class BeamForbidden:
                    def __getattr__(self, name):
                        raise RuntimeError('STOP: unexpected BEAM fallback: ' + name)

                http_env = dict(
                    CORE_C1_GROUP_CANDIDATE='YES_LOCAL_TEST_ONLY',
                    CORE_C1_GROUP_PG_HOST='127.0.0.1',
                    CORE_C1_GROUP_PG_PORT='5433',
                    CORE_C1_GROUP_PG_DATABASE='coreanalytics_c1_migration_test',
                    CORE_C1_GROUP_PG_USER=role,
                    CORE_C1_GROUP_PG_PASSWORD='transaction-only-not-a-login',
                    CORE_ALLOWED_BROWSER_ORIGINS='',
                )
                app = Flask('c1_clean_staging_http_e2e')
                app.config['TESTING'] = True
                app.register_blueprint(management_http.management_bp)
                client = app.test_client()
                csrf = secrets.token_urlsafe(32)
                client.set_cookie('core_session', 'pg.' + raw_session_token)
                client.set_cookie('core_csrf', csrf)

                def http(method, route, payload=None, csrf_header=csrf, remote='127.0.0.1'):
                    headers = {'Origin':'http://localhost:5011', 'X-CSRF-Token':csrf_header}
                    resp = client.open(route, method=method, json=payload,
                        base_url='http://localhost:5011', headers=headers,
                        environ_overrides={'REMOTE_ADDR':remote})
                    return resp.status_code, resp.get_json(silent=True)

                with patch.dict(os.environ, http_env), \
                     patch.object(management_http, 'core_api', BeamForbidden()):
                    # Confirm actual Flask CSRF helper, rather than replacing it
                    # with a mocked allow-all function.
                    status, body = http('POST', '/api/management/groups',
                                        {'group_name': 'CSRF denied'}, csrf_header='incorrect')
                    assert status == 403 and body.get('code') == 'C1_GROUP_CSRF_DENIED', (status, body)
                    status, body = http('POST', '/api/management/groups',
                                        {'group_name': 'Remote denied'}, remote='10.1.2.3')
                    assert status == 403 and body.get('code') == 'C1_GROUP_LOCAL_ONLY', (status, body)
                    status, body = http('POST', '/api/management/groups',
                                        {'group_name': 'C1 HTTP created ' + tag, 'group_code':'C1_HTTP_'+tag.upper()})
                    assert status == 201 and body.get('success') is True, (status, body)
                    http_gid = body.get('group_id') or body.get('data', [{}])[0].get('group_id')
                    http_gid = http_gid or body.get('group', {}).get('group_id')
                    assert http_gid, body
                    status, body = http('PUT', '/api/management/groups/' + http_gid,
                                        {'group_name':'C1 HTTP updated', 'description':'rollback only'})
                    assert status == 200 and body.get('success') is True, (status, body)
                    status, body = http('PATCH', '/api/management/groups/' + http_gid + '/status',
                                        {'is_active':False})
                    assert status == 200 and body.get('success') is True, (status, body)
                    status, body = http('PUT', '/api/management/users/' + target + '/groups',
                                        {'group_ids':[http_gid]})
                    assert status == 200 and body.get('success') is True, (status, body)
                    status, body = http('PUT', '/api/management/groups/' + http_gid + '/menus',
                                        {'menu_ids':[menu]})
                    assert status == 200 and body.get('success') is True, (status, body)
                    status, body = http('GET', '/api/management/groups/' + http_gid)
                    assert status == 200 and body.get('success') is True, (status, body)
                    # Valid CSRF but invalid authentication cookie must be rejected.
                    client.set_cookie('core_session', 'pg.' + 'A'*64)
                    status, body = http('POST', '/api/management/groups', {'group_name':'invalid cookie'})
                    assert status == 401 and body.get('code') == 'SESSION_INVALID', (status, body)
                    client.set_cookie('core_session', 'pg.' + raw_session_token)
                count_after_http = conn.execute("""SELECT count(*) AS n
                    FROM ca_identity.activity_event WHERE user_id=%s::uuid
                    AND session_id=%s::uuid AND module='GROUP_MANAGEMENT' """,
                    (actor, session)).fetchone()['n']
                assert count_after_http == 10, count_after_http
                passed.append('http_inprocess_native_five')
                passed.append('real_csrf_guard')
                passed.append('real_cookie_verifier')
                print('PASS: five real Flask HTTP routes + GET using native adapter in rollback transaction')
                print('PASS: real CSRF, local-only guard, invalid PG cookie, 10 audit rows in transaction')


            # SQL attempts against forbidden columns/tables must be rejected by PostgreSQL.
            forbidden = [
                ('change user active status', 'UPDATE ca_identity.user_account SET is_active=false WHERE user_id=%s::uuid', (actor,)),
                ('revoke session', "UPDATE ca_identity.user_session SET revoked_at=(clock_timestamp() AT TIME ZONE 'Asia/Jakarta') WHERE session_id=%s::uuid", (session,)),
                ('edit global menu', 'UPDATE ca_identity.menu SET menu_name=menu_name WHERE menu_id=%s::uuid', (menu,)),
                ('delete group', 'DELETE FROM ca_identity.user_group WHERE group_id=%s::uuid', (gid,)),
                ('delete audit', 'DELETE FROM ca_identity.activity_event WHERE user_id=%s::uuid', (actor,)),
            ]
            for label, sql, params in forbidden:
                conn.execute('SAVEPOINT c1_forbidden_probe')
                try:
                    conn.execute(sql, params)
                except psycopg.errors.InsufficientPrivilege:
                    conn.execute('ROLLBACK TO SAVEPOINT c1_forbidden_probe')
                else:
                    raise AssertionError('STOP: forbidden SQL unexpectedly succeeded: '+ label)
            print('PASS: 5 forbidden SQL mutations denied (42501)'); passed.append('denied_mutations')
            assert candidate._permission(conn, actor)
            print('PASS: authorized actor still retains permission')
            print('PASS: minimum-privilege adapter integration complete; ROLLBACK pending')
    finally:
        try:
            conn.rollback()
            print('ROLLBACK executed: fixture, ephemeral role, and grants not committed')
        finally:
            conn.close()
    # A NEW connection sees only persistent records; verify zero leakage.
    with psycopg.connect(host=host, port=port, dbname='coreanalytics_c1_migration_test',
                         user=user, password=password, row_factory=dict_row,
                         connect_timeout=5) as verify:
        verify.execute('SET TRANSACTION READ ONLY')
        after = {t:verify.execute(f'SELECT count(*) AS n FROM ca_identity.{t}').fetchone()['n'] for t in tables}
        assert after == baseline, ('STAGING_COUNTS_CHANGED', baseline, after)
        assert verify.execute("SELECT is_active FROM ca_identity.menu WHERE menu_code='GROUP_MANAGEMENT'").fetchone()['is_active'] is False
        assert verify.execute('SELECT count(*) AS n FROM pg_roles WHERE rolname=%s', (role,)).fetchone()['n'] == 0
        assert verify.execute("SELECT count(*) AS n FROM ca_identity.user_account WHERE username LIKE %s", ('c1_it_%'+tag,)).fetchone()['n'] == 0
        verify.rollback()
    print(json.dumps({'status':'PASS_C1_CLEAN_STAGING_HTTP_DB_INPROCESS_ROLLBACK',
                      'database':'coreanalytics_c1_migration_test', 'checks_passed':passed,
                      'five_native_methods_passed': len(set(passed) &
                        {'create_group','update_group','set_group_active','save_user_groups','save_group_menus'}) == 5,
                      'real_http_login_tested': False,
                      'flask_inprocess_http_tested':True,
                      'real_csrf_tested':True,
                      'real_pg_session_token_tested':True,
                      'database_role_persisted':False, 'independent_rollback_verified':True,
                      'beam_modified':False,'production_modified':False,'cutover_allowed':False}, indent=2))


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('--host', default='127.0.0.1')
    parser.add_argument('--port', type=int, default=5433)
    parser.add_argument('--user', default='postgres')
    parser.add_argument('--rollback-only', action='store_true')
    args = parser.parse_args()
    if not args.rollback_only:
        parser.error('explicit --rollback-only required')
    run(args.host, args.port, args.user)
