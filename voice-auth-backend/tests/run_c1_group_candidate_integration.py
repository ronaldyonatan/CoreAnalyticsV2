"""One-transaction adapter integration test; requires psycopg 3.

Connects as a PostgreSQL administrator to *coreanalytics_c1_test* only, creates
an ephemeral NOLOGIN test role with minimum grants, sets that role, exercises
all five methods against uncommitted fixtures, then ROLLBACK in finally.
No application .env changes, no HTTP wiring, no persistent roles or grants.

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
from contextlib import contextmanager
from pathlib import Path
from unittest.mock import patch


def run(host: str, port: int, user: str) -> None:
    if host not in ("127.0.0.1", "localhost", "::1"):
        raise RuntimeError("STOP: only local connection allowed")
    password = getpass.getpass(f"PostgreSQL TEST administrator password ({user}): ")
    import psycopg
    from psycopg.rows import dict_row

    # A connection to the hard-coded test database, never a supplied DSN.
    conn = psycopg.connect(host=host, port=port, dbname="coreanalytics_c1_test",
                           user=user, password=password, row_factory=dict_row,
                           connect_timeout=5)
    lock_probe = None
    try:
        conn.execute("SET LOCAL lock_timeout = '3s'")
        conn.execute("SET LOCAL statement_timeout = '20s'")
        info = conn.execute("SELECT current_database() AS db, current_user AS role").fetchone()
        if info['db'] != 'coreanalytics_c1_test':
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
        if conn.execute("SELECT 1 FROM ca_identity.menu WHERE lower(menu_code)='group_management'").fetchone():
            raise RuntimeError("STOP: GROUP_MANAGEMENT menu already exists")
        role = "c1_group_it_" + uuid.uuid4().hex[:12]
        # Role identifier is generated exclusively from UUID hex, never user-controlled.
        conn.execute(f'CREATE ROLE "{role}" NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOINHERIT')
        conn.execute(f'GRANT USAGE ON SCHEMA ca_identity TO "{role}"')
        conn.execute(f'''GRANT SELECT ON ca_identity.user_account, ca_identity.user_session,
            ca_identity.user_group, ca_identity.user_group_member, ca_identity.group_menu_access,
            ca_identity.menu, ca_identity.activity_event TO "{role}"''')
        conn.execute(f'GRANT UPDATE ON ca_identity.user_account, ca_identity.user_session TO "{role}"')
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
        menu = conn.execute("""
            INSERT INTO ca_identity.menu(menu_code,menu_name,route_key)
            VALUES ('GROUP_MANAGEMENT','C1 temporary admin menu',%s)
            RETURNING menu_id::text AS id
        """, ('c1_it_'+tag,)).fetchone()['id']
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
            # Only this trusted test runner substitutes the adapter's normal connector;
            # no commit and no connection closing occurs in any adapter method.
            yield conn

        adapter = candidate.GroupCandidatePgAdapter()
        with patch.object(candidate, '_connection', existing_transaction):
            verified = verify_pg_test_session('pg.' + raw_session_token)
            assert verified == {'database': 'coreanalytics_c1_test',
                                'user_id': actor, 'session_id': session}, verified
            print('PASS: real test PG session verifier identifies actor and session')
            assert verify_pg_test_session(raw_session_token) is None
            assert verify_pg_test_session('pg.' + uuid.uuid4().hex * 2) is None
            print('PASS: BEAM-style and unknown tokens rejected by real verifier')

            # Temporarily revoke session in a savepoint; the verifier must
            # deny it and it must become valid after rolling back the savepoint.
            conn.execute('SAVEPOINT c1_verifier_revoked')
            conn.execute("UPDATE ca_identity.user_session SET revoked_at="
                         "(clock_timestamp() AT TIME ZONE 'Asia/Jakarta') "
                         "WHERE session_id=%s::uuid", (session,))
            assert verify_pg_test_session('pg.' + raw_session_token) is None
            conn.execute('ROLLBACK TO SAVEPOINT c1_verifier_revoked')
            assert verify_pg_test_session('pg.' + raw_session_token) == verified
            print('PASS: revoked session denied and savepoint restored')

            created = adapter.create_group(group_code='C1_IT_NEW_'+tag.upper(),
                                           group_name='C1 integration group',
                                           actor_id=actor, session_id=session)
            assert created['data'][0]['success'] is True, created
            gid = created['data'][0]['group_id']
            print('PASS: create_group')
            edited = adapter.update_group(group_id=gid, group_name='C1 renamed group',
                                          description='test', actor_id=actor, session_id=session)
            assert edited['data'][0]['code']=='GROUP_UPDATED', edited
            print('PASS: update_group')
            toggled = adapter.set_group_active(group_id=gid, is_active=False,
                                               actor_id=actor, session_id=session)
            assert toggled['data'][0]['code']=='GROUP_STATUS_UPDATED', toggled
            print('PASS: set_group_active')
            assigned = adapter.save_user_groups(user_id=target, group_ids=[gid],
                                                actor_id=actor, session_id=session)
            assert assigned['data'][0]['group_count']==1, assigned
            print('PASS: save_user_groups')
            menus = adapter.save_group_menus(group_id=gid, menu_ids=[menu],
                                             actor_id=actor, session_id=session)
            assert menus['data'][0]['menu_count']==1, menus
            print('PASS: save_group_menus')
            count = conn.execute("""
                SELECT count(*) AS n FROM ca_identity.activity_event
                WHERE user_id=%s::uuid AND session_id=%s::uuid
                  AND module='GROUP_MANAGEMENT'
            """, (actor, session)).fetchone()['n']
            assert count == 5, f"Expected 5 atomic audit rows, found {count}"
            print('PASS: 5 audit rows in same transaction')

            # C1 READ-after-WRITE: real main management blueprint and actual SQL,
            # with one shared uncommitted transaction. This DOES NOT test
            # independent committed READ connections or runtime deployment.
            from app.services import management_pg_group_read_candidate as read_candidate
            from app.routes import management_api as main_routes
            from flask import Flask
            from unittest.mock import Mock

            # Never supply administrator credentials to the application env:
            # both READ and WRITE connectors are overridden in this harness.
            c1_flags = {
                'CORE_C1_GROUP_CANDIDATE': 'YES_LOCAL_TEST_ONLY',
                'CORE_C1_GROUP_PG_HOST': '127.0.0.1',
                'CORE_C1_GROUP_PG_DATABASE': 'coreanalytics_c1_test',
                'CORE_C1_GROUP_PG_USER': 'c1_harness_connection_override',
                'CORE_C1_GROUP_PG_PASSWORD': 'not_a_real_password',
                'CORE_IDENTITY_PG_MANAGEMENT_READ_PROVIDER': '',
            }
            beam_spy = Mock(name='BEAM_MUST_NOT_BE_CALLED')
            rw_app = Flask('c1_group_main_rw_transaction_test')
            rw_app.config['TESTING'] = True
            rw_app.register_blueprint(main_routes.management_bp)
            rw_client = rw_app.test_client()
            rw_client.set_cookie('core_session', 'pg.' + raw_session_token)
            rw_client.set_cookie('core_csrf', 'c1-rw-csrf-test')
            rw_headers = {'Origin': 'http://localhost:5011',
                          'X-CSRF-Token': 'c1-rw-csrf-test'}
            rw_opts = {'base_url': 'http://localhost:5011',
                       'environ_overrides': {'REMOTE_ADDR': '127.0.0.1'}}

            def checked(method, path, expected, *, payload=None):
                opts = dict(rw_opts)
                if payload is not None:
                    opts['json'] = payload
                if method != 'get':
                    opts['headers'] = rw_headers
                reply = getattr(rw_client, method)(path, **opts)
                body = reply.get_json()
                assert reply.status_code == expected, (method, path, reply.status_code, body)
                assert isinstance(body, dict) and body.get('success') is True, (method, path, body)
                return body

            with patch.object(read_candidate, '_read_conn', existing_transaction), \
                 patch.dict(os.environ, c1_flags), \
                 patch.object(main_routes, 'core_api', beam_spy):
                conn.execute('SAVEPOINT c1_main_read_after_write')
                rw_gid = None
                try:
                    rw_code = 'C1_RW_' + tag.upper()
                    created_http = checked('post', '/api/management/groups', 201,
                        payload={'group_code': rw_code, 'group_name': 'C1 RW initial',
                                 'description': 'new'})
                    rw_gid = created_http['group']['group_id']
                    group_uri = '/api/management/groups/' + rw_gid
                    list_uri = '/api/management/groups?search=' + rw_code
                    listing = checked('get', list_uri, 200)
                    assert listing['total_items'] == 1 and len(listing['items']) == 1, listing
                    assert listing['items'][0]['group_id'] == rw_gid, listing
                    assert listing['summary']['total_groups'] >= 3, listing
                    detail = checked('get', group_uri, 200)['group']
                    assert detail['group_name'] == 'C1 RW initial' and detail['is_active'], detail
                    print('PASS: main HTTP POST /groups -> GET list + detail (same PG transaction)')

                    checked('put', group_uri, 200,
                            payload={'group_name': 'C1 RW updated', 'description': 'edited'})
                    detail = checked('get', group_uri, 200)['group']
                    assert detail['group_name'] == 'C1 RW updated' and detail['description'] == 'edited', detail
                    checked('patch', group_uri+'/status', 200, payload={'is_active': False})
                    detail = checked('get', group_uri, 200)['group']
                    assert detail['is_active'] is False, detail
                    inactive = checked('get', list_uri+'&status=inactive', 200)
                    active = checked('get', list_uri+'&status=active', 200)
                    assert inactive['total_items'] == 1 and active['total_items'] == 0, (inactive, active)
                    print('PASS: main HTTP update/status -> GET detail + filtered list')

                    checked('put', '/api/management/users/'+target+'/groups', 200,
                            payload={'group_ids': [rw_gid]})
                    checked('put', group_uri+'/menus', 200, payload={'menu_ids': [menu]})
                    detail = checked('get', group_uri, 200)['group']
                    assert detail['user_count'] == 1 and detail['menu_count'] == 1, detail
                    menus_http = checked('get', group_uri+'/menus', 200)
                    assert any(m.get('menu_id') == menu and m.get('can_view') is True
                               for m in menus_http['items']), menus_http
                    print('PASS: main HTTP membership/menu WRITE -> GET counts + menu can_view')

                    rw_client.set_cookie('core_session', 'pg.' + uuid.uuid4().hex * 2)
                    denial = rw_client.get(list_uri, **rw_opts)
                    assert denial.status_code == 401, (denial.status_code, denial.get_json())
                    rw_client.set_cookie('core_session', 'beam-cookie')
                    denial = rw_client.get(group_uri, **rw_opts)
                    assert denial.status_code == 401, (denial.status_code, denial.get_json())
                    rw_client.set_cookie('core_session', 'pg.' + raw_session_token)
                    assert not beam_spy.mock_calls, f'Unexpected BEAM calls: {beam_spy.mock_calls}'
                    print('PASS: main GET rejects invalid cookies; no BEAM calls')
                finally:
                    conn.execute('ROLLBACK TO SAVEPOINT c1_main_read_after_write')
                # A complete rollback-to-savepoint, before outer rollback.
                assert conn.execute('''SELECT count(*) AS n FROM ca_identity.user_group
                    WHERE group_code=%s''', (rw_code,)).fetchone()['n'] == 0
                assert conn.execute('''SELECT count(*) AS n FROM ca_identity.activity_event
                    WHERE user_id=%s::uuid AND session_id=%s::uuid AND module='GROUP_MANAGEMENT'
                ''', (actor, session)).fetchone()['n'] == 5
                print('PASS: main HTTP READ-after-WRITE savepoint rolled back, prior audit intact')

            # Full Flask test-client request using the REAL verifier and REAL
            # adapter on the same transaction. Never register in server.py.
            from flask import Flask
            from app.routes.management_pg_group_http_candidate import create_isolated_group_blueprint
            webapp = Flask('c1_group_isolated_test')
            webapp.register_blueprint(create_isolated_group_blueprint(
                verify_pg_test_session=verify_pg_test_session, adapter=adapter))
            client = webapp.test_client()
            client.set_cookie('core_session', 'pg.' + raw_session_token)
            client.set_cookie('core_csrf', 'c1-csrf-only-test')
            headers = {'Origin': 'http://localhost:5011', 'X-CSRF-Token': 'c1-csrf-only-test'}
            opts = dict(base_url='http://localhost:5011',
                        environ_overrides={'REMOTE_ADDR': '127.0.0.1'})
            with patch('app.routes.management_pg_group_http_candidate._candidate_enabled',
                       return_value=True):
                conn.execute('SAVEPOINT c1_http_real')
                reply = client.post('/api/management/groups', json={
                    'group_code': 'C1_HTTP_'+tag.upper(), 'group_name': 'Real HTTP test group',
                    'actor_id': target, 'session_id': str(uuid.uuid4())
                }, headers=headers, **opts)
                assert reply.status_code == 201, (reply.status_code, reply.get_json())
                assert reply.get_json()['success'] is True, reply.get_json()
                conn.execute('ROLLBACK TO SAVEPOINT c1_http_real')
                print('PASS: real HTTP POST -> PG verifier -> adapter -> rollback to savepoint')

                client.set_cookie('core_session', 'pg.' + uuid.uuid4().hex * 2)
                invalid = client.post('/api/management/groups',
                    json={'group_name': 'Must not write'}, headers=headers, **opts)
                assert invalid.status_code == 401, (invalid.status_code, invalid.get_json())
                client.set_cookie('core_session', 'beam-cookie')
                beam = client.post('/api/management/groups',
                    json={'group_name': 'Must not write'}, headers=headers, **opts)
                assert beam.status_code == 401, (beam.status_code, beam.get_json())
                client.set_cookie('core_session', 'pg.' + raw_session_token)
                print('PASS: real HTTP rejects unknown PG and BEAM-style cookies')
            assert conn.execute("""SELECT count(*) AS n FROM ca_identity.activity_event
                WHERE user_id=%s::uuid AND session_id=%s::uuid
                  AND module='GROUP_MANAGEMENT'""", (actor, session)).fetchone()['n'] == 5
            # Deny when no PG permission; this raises before any DB-side error.
            try:
                adapter.create_group(group_code='C1_IT_DENIED_'+tag.upper(),
                                     group_name='Denied',actor_id=target,session_id=session)
            except candidate.GroupCandidateDenied:
                print('PASS: wrong actor/session rejected')
            else:
                raise AssertionError('Unauthorized actor unexpectedly accepted')
            # Failure injection: verify the previously changed rows and audit entries
            # are fully restored when a database error happens during audit.
            before = conn.execute('''SELECT group_name FROM ca_identity.user_group
                                     WHERE group_id=%s::uuid''', (gid,)).fetchone()['group_name']
            conn.execute('SAVEPOINT c1_audit_failure')
            try:
                with patch.object(candidate, '_audit', side_effect=lambda *_args, **_kwargs: conn.execute('SELECT 1/0')):
                    adapter.update_group(group_id=gid, group_name='SHOULD NEVER PERSIST',
                                         actor_id=actor, session_id=session)
            except psycopg.errors.DivisionByZero:
                # SQL error aborts the subtransaction; rollback restores DML.
                conn.execute('ROLLBACK TO SAVEPOINT c1_audit_failure')
            else:
                raise AssertionError('Injected SQL audit failure did not occur')
            after = conn.execute('''SELECT group_name FROM ca_identity.user_group
                                    WHERE group_id=%s::uuid''', (gid,)).fetchone()['group_name']
            assert after == before, 'Update was not reverted after audit SQL failure'
            audit_count = conn.execute('''SELECT count(*) AS n FROM ca_identity.activity_event
                                          WHERE user_id=%s::uuid AND session_id=%s::uuid
                                            AND module='GROUP_MANAGEMENT' ''', (actor, session)).fetchone()['n']
            assert audit_count == 5, 'Audit count changed after failure rollback'
            print('PASS: SQL audit failure injection rolled back update and audit')

            # Authorization fail-closed: actor must retain their last group permission.
            for name, operation in [
                ('deactivate own admin group', lambda: adapter.set_group_active(
                    group_id=admin_group, is_active=False, actor_id=actor, session_id=session)),
                ('remove own last group', lambda: adapter.save_user_groups(
                    user_id=actor, group_ids=[], actor_id=actor, session_id=session)),
                ('remove own admin menu', lambda: adapter.save_group_menus(
                    group_id=admin_group, menu_ids=[], actor_id=actor, session_id=session)),
            ]:
                conn.execute('SAVEPOINT c1_self_lockout')
                try:
                    operation()
                except candidate.GroupCandidateDenied:
                    conn.execute('ROLLBACK TO SAVEPOINT c1_self_lockout')
                else:
                    raise AssertionError(f'Self-lockout was not rejected: {name}')
            assert candidate._permission(conn, actor), 'Admin permission unexpectedly lost'
            print('PASS: 3 self-lockout scenarios rejected without mutations')

            # Concurrency on a *different DB session*: assert that the installed
            # database trigger cannot bypass the exclusive auth transaction barrier.
            # Uncommitted fixtures stay invisible to this other session; use a new
            # unique group row that would otherwise be insertable.
            lock_probe = psycopg.connect(host=host, port=port,
                                         dbname='coreanalytics_c1_test', user=user,
                                         password=password, row_factory=dict_row,
                                         connect_timeout=5)
            lock_probe.execute("SET LOCAL lock_timeout = '800ms'")
            lock_probe.execute("SET LOCAL statement_timeout = '2500ms'")
            try:
                lock_probe.execute('''INSERT INTO ca_identity.user_group(group_code, group_name)
                                      VALUES (%s, 'C1 lock probe')''', ('C1_LOCK_'+uuid.uuid4().hex[:16].upper(),))
            except psycopg.errors.LockNotAvailable:
                lock_probe.rollback()
                print('PASS: competing INSERT blocked by authorization barrier (55P03)')
            else:
                raise AssertionError('Trigger did not block competing authorization write')

            print('PASS: integration and resilience assertions complete; ROLLBACK pending')
    finally:
        try:
            # Force rollback even when assertions or SQL fail.
            conn.rollback()
            print('ROLLBACK executed: fixtures, role, and grants not committed')
        finally:
            conn.close()
            if lock_probe is not None:
                lock_probe.rollback()
                lock_probe.close()


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('--host', default='127.0.0.1')
    parser.add_argument('--port', type=int, default=5432)
    parser.add_argument('--user', default='postgres')
    args = parser.parse_args()
    run(args.host, args.port, args.user)
