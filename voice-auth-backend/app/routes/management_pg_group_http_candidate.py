"""Isolated HTTP contract candidate. NOT REGISTERED by the production application.

Only an explicit test harness may construct and register this blueprint. The
verifier must resolve a PG cookie against the SAME isolated test database;
it must return a server-verified session_id, user_id and database marker.
No BEAM fallback, no runtime override of the existing management blueprint.
"""
from __future__ import annotations

import re
from typing import Callable, Any

from flask import Blueprint, jsonify, request

from app.services.management_pg_group_candidate import (
    GroupCandidateDisabled, GroupCandidateDenied, GroupCandidateInvalid,
    _candidate_enabled,
    pg_group_candidate,
)

_EXPECTED_DB = 'coreanalytics_c1_test'
_ALLOWED_HOSTS = {'localhost:5011', '127.0.0.1:5011'}


def _bad(code: str, status: int):
    return jsonify({'success': False, 'code': code}), status


def _row(response: Any):
    if not isinstance(response, dict):
        return None
    data = response.get('data')
    return data[0] if isinstance(data, list) and data and isinstance(data[0], dict) else None


def _group_code_from_name(name: str):
    return re.sub(r'[^A-Z0-9]+', '_', name.upper()).strip('_')[:50].rstrip('_')


def create_isolated_group_blueprint(*, verify_pg_test_session: Callable,
                                    adapter=None) -> Blueprint:
    """Explicitly constructed in tests; NEVER import/register in server.py.

    verify_pg_test_session(cookie) must independently validate a server-side
    PostgreSQL session against coreanalytics_c1_test and return trusted fields.
    A test fake is permitted only in isolated Flask app unit tests.
    """
    if not callable(verify_pg_test_session):
        raise TypeError('verified PG test session callback required')
    adapter = adapter if adapter is not None else pg_group_candidate
    bp = Blueprint('c1_group_http_isolated', __name__, url_prefix='/api/management')

    @bp.before_request
    def guard():
        if not _candidate_enabled():
            return _bad('C1_GROUP_CANDIDATE_DISABLED', 503)
        if request.host not in _ALLOWED_HOSTS or request.remote_addr not in ('127.0.0.1', '::1'):
            return _bad('C1_GROUP_LOCAL_ONLY', 403)
        # Reuse normal Flask CSRF + Origin contract. No cross-origin exceptions.
        from app.services.session_security import valid_csrf
        if not valid_csrf():
            return _bad('C1_GROUP_CSRF_DENIED', 403)
        cookie = request.cookies.get('core_session', '')
        if not cookie.startswith('pg.'):
            return _bad('SESSION_INVALID', 401)
        try:
            identity = verify_pg_test_session(cookie)
        except Exception:
            return _bad('SESSION_UNAVAILABLE', 503)
        if (not isinstance(identity, dict) or identity.get('database') != _EXPECTED_DB
                or not identity.get('user_id') or not identity.get('session_id')):
            return _bad('SESSION_INVALID', 401)
        from flask import g
        g.c1_actor_id = identity['user_id']
        g.c1_session_id = identity['session_id']

    def invoke(method: str, args: dict, success_status: int = 200):
        from flask import g
        try:
            result = getattr(adapter, method)(
                **args, actor_id=g.c1_actor_id, session_id=g.c1_session_id
            )
            row = _row(result)
            if row is None:
                return _bad('INVALID_PG_RESPONSE', 502)
            if row.get('success') is not True:
                code = row.get('code') or 'GROUP_OPERATION_FAILED'
                return _bad(code, 404 if code in ('GROUP_NOT_FOUND', 'USER_NOT_FOUND') else 400)
            code = row.get('code')
            message = {
                'create_group': 'Group berhasil dibuat.',
                'update_group': 'Group berhasil diperbarui.',
                'set_group_active': 'Group status berhasil diperbarui.',
                'save_user_groups': 'User group access berhasil disimpan.',
                'save_group_menus': 'Group menu access berhasil disimpan.',
            }[method]
            if method in ('create_group', 'update_group', 'set_group_active'):
                return jsonify({
                    'success': True, 'code': code, 'message': message,
                    'group': {key: row.get(key) for key in (
                        'group_id', 'group_code', 'group_name', 'description',
                        'is_active', 'created_at', 'updated_at')},
                }), success_status
            if method == 'save_user_groups':
                return jsonify({'success': True, 'code': code, 'message': message, 'user_id': row.get('user_id'),
                                'group_count': row.get('group_count')}), success_status
            return jsonify({'success': True, 'code': code, 'message': message, 'group_id': row.get('group_id'),
                            'menu_count': row.get('menu_count')}), success_status
        except GroupCandidateDisabled:
            return _bad('C1_GROUP_CANDIDATE_DISABLED', 503)
        except GroupCandidateDenied:
            return _bad('GROUP_MANAGEMENT_WRITE_DENIED', 403)
        except GroupCandidateInvalid as exc:
            return _bad(str(exc), 400)
        except Exception:
            return _bad('PG_GROUP_WRITE_UNAVAILABLE', 503)

    def body():
        value = request.get_json(silent=True)
        return value if isinstance(value, dict) else {}

    @bp.route('/groups', methods=['POST'])
    def create_group():
        data = body()
        name = str(data.get('group_name') or '').strip()
        if not name:
            return _bad('GROUP_NAME_REQUIRED', 400)
        code = str(data.get('group_code') or '').strip() or _group_code_from_name(name)
        return invoke('create_group', {'group_code': code, 'group_name': name,
                                       'description': data.get('description') or ''}, 201)

    @bp.route('/groups/<group_id>', methods=['PUT'])
    def update_group(group_id):
        data = body()
        name = str(data.get('group_name') or '').strip()
        if not name:
            return _bad('GROUP_NAME_REQUIRED', 400)
        return invoke('update_group', {'group_id': group_id, 'group_name': name,
                                       'description': data.get('description') or ''})

    @bp.route('/groups/<group_id>/status', methods=['PATCH'])
    def set_group_status(group_id):
        data = body()
        if 'is_active' not in data:
            return _bad('IS_ACTIVE_REQUIRED', 400)
        val = data['is_active']
        if isinstance(val, bool):
            active = val
        elif val in (0, 1, '0', '1'):
            active = str(val) == '1'
        else:
            return _bad('INVALID_IS_ACTIVE', 400)
        return invoke('set_group_active', {'group_id': group_id, 'is_active': active})

    @bp.route('/users/<user_id>/groups', methods=['PUT'])
    def save_user_groups(user_id):
        data = body()
        if 'group_ids' not in data:
            return _bad('GROUP_IDS_REQUIRED', 400)
        if not isinstance(data['group_ids'], list):
            return _bad('INVALID_GROUP_IDS', 400)
        return invoke('save_user_groups', {'user_id': user_id, 'group_ids': data['group_ids']})

    @bp.route('/groups/<group_id>/menus', methods=['PUT'])
    def save_group_menus(group_id):
        data = body()
        if 'menu_ids' not in data:
            return _bad('MENU_IDS_REQUIRED', 400)
        if not isinstance(data['menu_ids'], list):
            return _bad('INVALID_MENU_IDS', 400)
        return invoke('save_group_menus', {'group_id': group_id, 'menu_ids': data['menu_ids']})

    return bp
