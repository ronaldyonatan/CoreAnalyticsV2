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
            # All adapter requests share the rollback-only test transaction.
            yield conn

        adapter = candidate.GroupCandidatePgAdapter()
        with patch.object(candidate, '_connection', existing_transaction):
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
            print('PASS: create_group')
            edited = adapter.update_group(group_id=gid, group_name='C1 minimal updated',
                                          description='role test', actor_id=actor, session_id=session)
            assert edited['data'][0]['code'] == 'GROUP_UPDATED', edited
            print('PASS: update_group')
            toggled = adapter.set_group_active(group_id=gid, is_active=False,
                                               actor_id=actor, session_id=session)
            assert toggled['data'][0]['code'] == 'GROUP_STATUS_UPDATED', toggled
            print('PASS: set_group_active')
            assigned = adapter.save_user_groups(user_id=target, group_ids=[gid],
                                                actor_id=actor, session_id=session)
            assert assigned['data'][0]['group_count'] == 1, assigned
            print('PASS: save_user_groups')
            menus = adapter.save_group_menus(group_id=gid, menu_ids=[menu],
                                             actor_id=actor, session_id=session)
            assert menus['data'][0]['menu_count'] == 1, menus
            print('PASS: save_group_menus')
            count = conn.execute('''SELECT count(*) AS n FROM ca_identity.activity_event
                WHERE user_id=%s::uuid AND session_id=%s::uuid
                  AND module='GROUP_MANAGEMENT' ''', (actor, session)).fetchone()['n']
            assert count == 5, count
            print('PASS: five atomic audit INSERTs')

            from app.services import management_pg_group_read_candidate as read_candidate
            with patch.object(read_candidate, '_read_conn', existing_transaction):
                # The adapter's permission check also exercises the same real user/session locks.
                assert read_candidate.can_read_group_management(actor, session)
                print('PASS: real group READ permission under restricted role')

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
            print('PASS: 5 forbidden SQL mutations denied (42501)')
            assert candidate._permission(conn, actor)
            print('PASS: authorized actor still retains permission')
            print('PASS: minimum-privilege adapter integration complete; ROLLBACK pending')
    finally:
        try:
            conn.rollback()
            print('ROLLBACK executed: fixture, ephemeral role, and grants not committed')
        finally:
            conn.close()


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('--host', default='127.0.0.1')
    parser.add_argument('--port', type=int, default=5432)
    parser.add_argument('--user', default='postgres')
    args = parser.parse_args()
    run(args.host, args.port, args.user)
