#!/usr/bin/env python3
"""C1-G4 mocked HTTP security regression. No database or HTTP server required.

Uses an isolated Flask app and mocks session, RBAC, write gate and repository.
The real valid_csrf() is used to check cookie, header and Origin.
"""
from __future__ import annotations

import os
from contextlib import ExitStack
from pathlib import Path
from unittest.mock import patch

from flask import Flask

ROOT = Path(__file__).resolve().parents[1]
BASE = 'http://127.0.0.1:5011'
USER_ID = '11111111-1111-4111-8111-111111111111'
TARGET_ID = '22222222-2222-4222-8222-222222222222'
CSRF = 'c1g4-test-token-not-a-real-secret'
ENDPOINTS = (
    ('PATCH', f'/api/management/users/{TARGET_ID}/profile', {'display_name': 'Test', 'email': 'test@example.invalid'}),
    ('PATCH', f'/api/management/users/{TARGET_ID}/status', {'is_active': True}),
    ('POST', f'/api/management/users/{TARGET_ID}/unlock', None),
)


def require(condition, message):
    if not condition:
        raise AssertionError(message)


def response_for(verb, url, payload, *, cookie=True, csrf=True, origin=BASE,
                 menu=True, edit=False, enabled=False, permission_error=False):
    """Single request, patching every external dependency; return response and mock."""
    from app.routes.management_api import management_bp
    app = Flask('c1g4_isolated_test')
    app.register_blueprint(management_bp)
    app.config.update(TESTING=True)
    client = app.test_client()
    if cookie:
        client.set_cookie(
            'core_session',
            'pg.synthetic-session',
            domain='127.0.0.1'
        )
        client.set_cookie(
            'core_csrf',
            CSRF,
            domain='127.0.0.1'
        )
    headers = {'Origin': origin}
    if csrf:
        headers['X-CSRF-Token'] = CSRF
    menus = [{'menu_code': 'USER_MANAGEMENT'}] if menu else []
    access = {'data': [{'success': True, 'menus_json': menus}]}
    result = {'data': [{'success': True, 'code': 'USER_UPDATED',
                        'user_id': TARGET_ID, 'username': 'disposable',
                        'display_name': 'Test', 'email': 'test@example.invalid',
                        'is_active': True, 'is_locked': False}]}
    with ExitStack() as s:
        s.enter_context(patch.dict(os.environ, {
            'CORE_IDENTITY_PG_MANAGEMENT_READ_PROVIDER': 'postgres',
            'CORE_ALLOWED_BROWSER_ORIGINS': '',
        }))
        s.enter_context(patch('app.routes.management_api.pg_management_reads_enabled', return_value=True))
        s.enter_context(patch('app.services.session_security.current_session',
                              return_value={'user_id': USER_ID, 'session_id': 'synthetic-session'}))
        s.enter_context(patch('app.services.management_pg_write_repository.c1_write_enabled',
                              return_value=enabled))
        s.enter_context(patch('app.services.identity_pg_repository.identity_pg.get_user_access',
                              return_value=access))
        edit_mock = s.enter_context(patch(
            'app.services.management_pg_authorization.can_edit_user_management', return_value=edit))
        if permission_error:
            edit_mock.side_effect = RuntimeError('simulated permission lookup failure')
        write_mock = s.enter_context(patch('app.routes.management_api._c1_call', return_value=result))
        response = client.open(url, method=verb, json=payload, headers=headers,
                               base_url=BASE, environ_overrides={'REMOTE_ADDR': '127.0.0.1'})
        count = write_mock.call_count
    return response, count


def main():
    route = (ROOT / 'app/routes/management_api.py').read_text()
    auth = (ROOT / 'app/services/management_pg_authorization.py').read_text()
    csrf = (ROOT / 'app/services/session_security.py').read_text()
    require('can_edit_user_management' in route and 'if is_c1:' in route,
            'C1-G2 permission guard not found')
    require(
        'if not c1_write_enabled():' in route
        and 'request.host not in (' in route
        and all(host in route for host in (
            "'127.0.0.1:5011'",
            "'localhost:5173'",
            "'127.0.0.1:5173'",
        ))
        and "request.remote_addr not in ('127.0.0.1', '::1')" in route,
        'C1 local write gate not found'
    )
    require('valid_csrf()' in route and "X-CSRF-Token" in csrf,
            'C1-G3 CSRF integration not found')
    require('gm.can_edit = TRUE' in auth and 'gm.can_view = TRUE' in auth,
            'C1-G2 explicit view/edit SQL constraints not found')
    print('STATIC: C1-G2, C1-G3, gate and read/edit SQL constraints — PASS')
    tests = 0
    for verb, url, payload in ENDPOINTS:
        cases = (
            ('no session cookie', dict(cookie=False), 401, 0),
            ('write gate disabled', dict(enabled=False), 503, 0),
            ('wrong origin', dict(enabled=True, origin='https://attacker.example'), 403, 0),
            ('missing csrf header', dict(enabled=True, csrf=False), 403, 0),
            ('view menu denied', dict(enabled=True, menu=False), 403, 0),
            ('view-only actor', dict(enabled=True, edit=False), 403, 0),
            ('authorization DB unavailable', dict(enabled=True, permission_error=True), 503, 0),
            ('authorized mocked write', dict(enabled=True, edit=True), 200, 1),
        )
        for label, args, expected_status, expected_writes in cases:
            response, writes = response_for(verb, url, payload, **args)
            require(response.status_code == expected_status,
                    f'{verb} {label}: expected {expected_status}, got {response.status_code}, {response.get_json()}')
            require(writes == expected_writes,
                    f'{verb} {label}: expected mocked adapter calls {expected_writes}, got {writes}')
            tests += 1
        print(f'PASS: {verb} {url.rsplit("/", 1)[-1]} — 8 cases')
    response, count = response_for('POST', '/api/management/users/register', {}, enabled=True, edit=True)
    require(response.status_code == 503 and count == 0,
            'Unmigrated management POST must remain blocked without calling adapter')
    tests += 1
    print('PASS: Unmigrated mutation remains disabled')
    print(f'RESULT: PASS ({tests} assertions; all write operations mocked; no SQL/real HTTP)')


if __name__ == '__main__':
    main()
