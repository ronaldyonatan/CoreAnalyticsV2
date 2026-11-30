"""Read-only, non-PII smoke test; does NOT switch Flask or create sessions."""
from __future__ import annotations
import getpass
import os
from app.services.identity_pg_repository import _connect, identity_pg


def main():
    os.environ.setdefault('CORE_IDENTITY_PG_HOST', '127.0.0.1')
    os.environ.setdefault('CORE_IDENTITY_PG_PORT', '5433')
    os.environ.setdefault('CORE_IDENTITY_PG_DATABASE', 'coreanalytics')
    os.environ.setdefault('CORE_IDENTITY_PG_USER', 'coreanalytics_app')
    if not os.getenv('CORE_IDENTITY_PG_PASSWORD'):
        os.environ['CORE_IDENTITY_PG_PASSWORD'] = getpass.getpass('PostgreSQL coreanalytics_app password: ')
    print('Phase 3B native Identity repository — READ-ONLY smoke test')
    with _connect() as conn, conn.cursor() as cur:
        cur.execute('SELECT current_database() AS db, current_user AS role')
        state = cur.fetchone()
        if state['db'] != 'coreanalytics' or state['role'] != 'coreanalytics_app':
            raise RuntimeError('Incorrect database or application role')
        cur.execute('SELECT count(*) AS n FROM ca_identity.user_account')
        assert cur.fetchone()['n'] == 9, 'Unexpected user count: verify against current snapshot'
        cur.execute('SELECT user_id FROM ca_identity.user_account ORDER BY user_id LIMIT 1')
        row = cur.fetchone()
    if row:
        result = identity_pg.get_user_access(str(row['user_id']))
        assert len(result['data']) == 1 and result['data'][0]['success']
        assert isinstance(result['data'][0]['groups_json'], str)
        assert isinstance(result['data'][0]['menus_json'], str)
    fake = identity_pg.get_user_auth('__phase3b_nonexistent_user__')
    assert fake['data'] == []
    fake_session = identity_pg.validate_user_session(token_hash='0'*64)
    assert fake_session['data'][0]['code'] == 'SESSION_INVALID'
    print('PASS: DB role, source count, access envelope, nonexistent user, invalid session')
    print('No password hashes, tokens, user identities, or voice data printed; no writes performed.')

if __name__ == '__main__':
    main()
