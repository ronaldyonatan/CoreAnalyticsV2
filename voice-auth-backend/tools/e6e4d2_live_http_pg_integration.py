#!/usr/bin/env python3
"""E6-E4D2 isolated Flask client -> real PG integration, SESSION BOUNDARY MOCKED.

No production routes or app source changes. Uses the proven E6-E3 synthetic
fixtures; writes are fixture setup/cleanup via local Docker postgres ONLY.
"""
from __future__ import annotations

import argparse
import os
import uuid
from pathlib import Path
from unittest.mock import patch

from dotenv import load_dotenv
from flask import Flask

from e6e3_connections_positive_integration import (
    DB, SNAPSHOT, cleanup_sql, ids_for, pg, setup_sql,
)

ROOT = Path(__file__).resolve().parents[1]
load_dotenv(ROOT / '.env', override=False)
BASE = '/api/studio/connections-pg-preview'
ENV = {
    'E6E4D1_HTTP_PREVIEW_ENABLED': 'YES_LOCAL_ONLY',
    'STUDIO_CONNECTIONS_PG_PREVIEW_ENABLED': 'YES_LOCAL_ONLY',
    'CORE_IDENTITY_PG_DATABASE': DB,
    'E6E4D1_SNAPSHOT_ID': SNAPSHOT,
}


def require_safe_environment():
    expected = {
        'CORE_IDENTITY_PG_DATABASE': DB,
        'CORE_IDENTITY_PG_PORT': '5433',
        'CORE_IDENTITY_PG_USER': 'coreanalytics_app',
    }
    for key, value in expected.items():
        if os.environ.get(key) != value:
            raise RuntimeError(f'STOP: {key} must equal {value}')
    if os.environ.get('CORE_IDENTITY_PG_HOST') not in ('localhost', '127.0.0.1', '::1'):
        raise RuntimeError('STOP: local PG host required')
    if not os.environ.get('CORE_IDENTITY_PG_PASSWORD'):
        raise RuntimeError('STOP: local PG app password required')
    # Check identity BEFORE creating any fixture. No real identities are modified.
    identity = pg("SELECT current_database() || ':' || current_user;")
    if identity != f'{DB}:postgres':
        raise RuntimeError('STOP: unexpected Docker administrative database identity')


def verify(r, expected_status, expected_code=None):
    if r.status_code != expected_status:
        raise AssertionError(f'HTTP {r.status_code} expected {expected_status}; body={r.get_json()}')
    if r.headers.get('Cache-Control') != 'no-store':
        raise AssertionError('Missing no-store response header')
    if expected_code and (r.get_json() or {}).get('code') != expected_code:
        raise AssertionError(f'Unexpected error code: {r.get_json()}')
    return r.get_json()


def assert_safe_rows(items):
    sensitive = {'password', 'encrypted_password', 'api_key', 'secret', 'token',
                 'encryption_key', 'ciphertext', 'nonce', 'key_material'}
    for item in items:
        if set(item) & sensitive:
            raise AssertionError('Secret key exposed in HTTP response')
        if item.get('credential_state') != 'REKEY_REQUIRED':
            raise AssertionError('Migrated connection unexpectedly rekeyed')
        if item.get('is_active') is not False or item.get('can_test_connection') is not False:
            raise AssertionError('Migrated connection unexpectedly usable')


def request_as(client, name, ids, *, data_studio=True, spoof=False):
    from app.routes import studio_connections_api
    actor = ids[name] if name else None
    session = {'user_id': actor} if actor else None
    menus = [{'route_key': 'data_studio'}] if data_studio else []
    kwargs = {}
    if spoof:
        kwargs = {'query_string': {'actor_user_id': ids['admin']},
                  'headers': {'X-Actor-User-ID': ids['admin']}}
    with patch.object(studio_connections_api, 'current_session', return_value=session), \
         patch.object(studio_connections_api, 'get_user_access_profile',
                      return_value={'menus': menus}):
        return client.get(BASE, **kwargs)


def run(ids):
    # Only isolated Flask app is built; blueprint is NOT registered in server.py.
    from app.routes.studio_connections_pg_http_preview import studio_connections_pg_preview_bp
    app = Flask('e6e4d2_test_only')
    app.register_blueprint(studio_connections_pg_preview_bp)
    client = app.test_client()

    with patch.dict(os.environ, ENV, clear=False):
        verify(request_as(client, None, ids), 401, 'AUTH_REQUIRED')
        verify(request_as(client, 'owner', ids, data_studio=False), 403, 'DATA_STUDIO_FORBIDDEN')
        print('PASS: missing session 401 and missing Data Studio permission 403', flush=True)

        for name, role in [('owner', 'OWNER'), ('editor', 'EDITOR'),
                           ('viewer', 'VIEWER'), ('group_editor', 'EDITOR')]:
            doc = verify(request_as(client, name, ids), 200)
            assert doc['success'] is True, doc
            rows = doc['data']
            assert len(rows) == 1, (name, len(rows))
            assert rows[0]['connection_id'] == ids['connection'], name
            assert rows[0]['effective_role'] == role, name
            assert_safe_rows(rows)
            print(f'PASS: HTTP {name} -> real PG role {role}, one synthetic connection', flush=True)

        doc = verify(request_as(client, 'admin', ids), 200)
        assert doc['success'] is True and len(doc['data']) == 9, doc
        assert all(item['effective_role'] == 'ADMIN' for item in doc['data'])
        assert_safe_rows(doc['data'])
        print('PASS: HTTP admin -> real PG 8 migrated + 1 synthetic connections', flush=True)

        for name in ('outsider', 'inactive_group_actor'):
            doc = verify(request_as(client, name, ids), 200)
            assert doc['data'] == [], (name, doc)
            print(f'PASS: HTTP {name} sees zero connections', flush=True)

        verify(request_as(client, 'inactive', ids), 403, 'OBJECT_ACCESS_ACTOR_INACTIVE')
        print('PASS: inactive PostgreSQL actor rejected by repository', flush=True)

        doc = verify(request_as(client, 'owner', ids, spoof=True), 200)
        assert len(doc['data']) == 1 and doc['data'][0]['effective_role'] == 'OWNER'
        print('PASS: spoofed admin actor in query/header cannot escalate Owner', flush=True)

        for method in ('post', 'put', 'patch', 'delete'):
            r = getattr(client, method)(BASE, json={'actor_user_id': ids['admin']})
            assert r.status_code == 405, (method, r.status_code)
        print('PASS: POST/PUT/PATCH/DELETE unsupported (405)', flush=True)

        with patch.dict(os.environ, {'E6E4D1_HTTP_PREVIEW_ENABLED': ''}, clear=False):
            verify(client.get(BASE), 503, 'PG_HTTP_PREVIEW_DISABLED')
        with patch.dict(os.environ, {'CORE_IDENTITY_PG_DATABASE': 'coreanalytics'}, clear=False):
            verify(client.get(BASE), 503, 'PG_HTTP_PREVIEW_DISABLED')
        print('PASS: disabled and production-DB gates refuse HTTP', flush=True)

    print('RESULT: E6-E4D2 FLASK TEST CLIENT -> REAL POSTGRESQL PASS (SESSION MOCKED; NOT DEPLOYED)', flush=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--cleanup', metavar='RUN_UUID')
    args = parser.parse_args()
    require_safe_environment()
    if args.cleanup:
        run_id = uuid.UUID(args.cleanup)
        pg(cleanup_sql(ids_for(run_id)))
        print('PASS: E6-E4D2 fixture cleanup', run_id, flush=True)
        return
    run_id = uuid.uuid4()
    ids = ids_for(run_id)
    print('E6-E4D2 RUN ID:', run_id, flush=True)
    print('Recovery: CORE_IDENTITY_PG_DATABASE=coreanalytics_c1_test PYTHONPATH=. '
          f'python tools/e6e4d2_live_http_pg_integration.py --cleanup {run_id}', flush=True)
    pg(setup_sql(ids))
    try:
        run(ids)
    finally:
        pg(cleanup_sql(ids))
        print('PASS: committed synthetic E6-E4D2 fixtures cleaned up', flush=True)


if __name__ == '__main__':
    main()
