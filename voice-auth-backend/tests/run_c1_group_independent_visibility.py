"""C1 test-only independent-connection COMMIT visibility probe.

Writes only one uniquely tagged ca_identity.user_group row in
coreanalytics_c1_test, commits, verifies on independent connection and deletes
by exact id+code+description. NEVER use against live/prod databases.

This is a database transaction-visibility test, not an HTTP / adapter test.
"""
from __future__ import annotations

import argparse
import getpass
import uuid

MARKER = 'C1_INDEPENDENT_VISIBILITY_DISPOSABLE_V1'
DB = 'coreanalytics_c1_test'


def run(host: str, port: int, user: str) -> None:
    if host not in ('127.0.0.1', 'localhost', '::1'):
        raise RuntimeError('STOP: loopback host required')
    if user != 'postgres':
        raise RuntimeError('STOP: run only as explicitly named test administrator postgres')
    import psycopg
    from psycopg.rows import dict_row

    password = getpass.getpass('PostgreSQL C1 TEST administrator password: ')
    connopts = dict(host=host, port=port, dbname=DB, user=user,
                    password=password, connect_timeout=5, row_factory=dict_row,
                    options='-c lock_timeout=3000 -c statement_timeout=15000')

    gid = str(uuid.uuid4())
    code = 'C1_VIS_' + uuid.uuid4().hex[:24].upper()
    old_name = 'C1 disposable visibility uncommitted'
    new_name = 'C1 disposable visibility committed'
    committed = False
    cleanup_ok = False

    # Separate physical connections, not a mock or shared transaction.
    with psycopg.connect(**connopts) as writer, psycopg.connect(**connopts) as reader:
        # Reader has fresh READ COMMITTED snapshot on each statement.
        reader.autocommit = True
        for c in (writer, reader):
            info = c.execute('SELECT current_database() AS db, inet_server_addr()::text AS address').fetchone()
            if info['db'] != DB:
                raise RuntimeError('STOP: database mismatch')
        if writer.info.backend_pid == reader.info.backend_pid:
            raise AssertionError('STOP: two independent PostgreSQL backends required')
        if not writer.execute("SELECT rolsuper FROM pg_roles WHERE rolname=current_user").fetchone()['rolsuper']:
            raise RuntimeError('STOP: test administrator required')
        if writer.execute("SELECT to_regclass('ca_identity.user_group') AS tbl").fetchone()['tbl'] is None:
            raise RuntimeError('STOP: expected ca_identity.user_group absent')
        writer.commit()  # End preflight read transaction, no data written.
        print('PASS: two independent PostgreSQL connections on coreanalytics_c1_test')
        print(f'DISPOSABLE GROUP ID: {gid}')
        print(f'DISPOSABLE GROUP CODE: {code}')
        print('Cleanup targets exact ID + code + marker; retain these if interrupted.')

        try:
            writer.execute('SELECT pg_advisory_xact_lock(%s, %s)', (130014, 1))
            writer.execute('''INSERT INTO ca_identity.user_group
                (group_id,group_code,group_name,description)
                VALUES (%s::uuid,%s,%s,%s)''', (gid, code, old_name, MARKER))
            before = reader.execute('''SELECT group_id FROM ca_identity.user_group
                                       WHERE group_id=%s::uuid AND group_code=%s AND description=%s''',
                                    (gid, code, MARKER)).fetchone()
            if before is not None:
                raise AssertionError('READ UNCOMMITTED: independent connection saw uncommitted row')
            print('PASS: independent READ does not see uncommitted INSERT')

            writer.commit()
            committed = True
            after = reader.execute('''SELECT group_name FROM ca_identity.user_group
                                      WHERE group_id=%s::uuid AND group_code=%s AND description=%s''',
                                   (gid, code, MARKER)).fetchone()
            if not after or after['group_name'] != old_name:
                raise AssertionError('Independent READ failed to see INSERT after COMMIT')
            print('PASS: independent READ sees INSERT after COMMIT')

            writer.execute('SELECT pg_advisory_xact_lock(%s, %s)', (130014, 1))
            updated = writer.execute('''UPDATE ca_identity.user_group SET group_name=%s
                WHERE group_id=%s::uuid AND group_code=%s AND description=%s
                RETURNING group_id''', (new_name, gid, code, MARKER)).fetchone()
            if not updated:
                raise AssertionError('Disposable group missing before UPDATE')
            old = reader.execute('''SELECT group_name FROM ca_identity.user_group
                                    WHERE group_id=%s::uuid AND group_code=%s AND description=%s''',
                                 (gid, code, MARKER)).fetchone()
            if not old or old['group_name'] != old_name:
                raise AssertionError('Independent READ saw uncommitted UPDATE')
            print('PASS: independent READ does not see uncommitted UPDATE')
            writer.commit()
            fresh = reader.execute('''SELECT group_name FROM ca_identity.user_group
                                      WHERE group_id=%s::uuid AND group_code=%s AND description=%s''',
                                   (gid, code, MARKER)).fetchone()
            if not fresh or fresh['group_name'] != new_name:
                raise AssertionError('Independent READ did not see UPDATE after COMMIT')
            print('PASS: independent READ sees UPDATE after COMMIT')
        finally:
            # Never delete by prefix; only exact generated UUID/code/marker.
            # Explicit rollback of any failed/in-flight write transaction first.
            writer.rollback()
            if committed:
                try:
                    writer.execute('SELECT pg_advisory_xact_lock(%s, %s)', (130014, 1))
                    deleted = writer.execute('''DELETE FROM ca_identity.user_group
                        WHERE group_id=%s::uuid AND group_code=%s AND description=%s
                        RETURNING group_id''', (gid, code, MARKER)).fetchall()
                    if len(deleted) != 1:
                        writer.rollback()
                        raise RuntimeError('STOP: expected exactly one tagged row for cleanup')
                    writer.commit()
                    residual = reader.execute('''SELECT 1 FROM ca_identity.user_group
                        WHERE group_id=%s::uuid AND group_code=%s AND description=%s''',
                                              (gid, code, MARKER)).fetchone()
                    if residual is not None:
                        raise RuntimeError('Cleanup verification failed on independent connection')
                    cleanup_ok = True
                    print('PASS: exact disposable group deleted and cleanup independently verified')
                except Exception:
                    writer.rollback()
                    print('CRITICAL: cleanup did not complete; retain the printed disposable ID and code')
                    raise
            else:
                print('PASS: no committed disposable row to clean up (writer rolled back)')

    if committed and not cleanup_ok:
        raise RuntimeError('STOP: committed fixture cleanup not verified')
    print('SUCCESS: independent connection COMMIT visibility probe passed')


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--host', default='127.0.0.1')
    parser.add_argument('--port', default=5432, type=int)
    parser.add_argument('--user', default='postgres')
    args = parser.parse_args()
    run(args.host, args.port, args.user)
