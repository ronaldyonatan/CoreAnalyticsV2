"""E6-E4D3C: DORMANT, isolated native Connections HTTP write contract.

Never register this blueprint in server.py. This module does NOT invoke SQL
writes or accept an actor id from requests. BEAM remains the active provider.
"""
from __future__ import annotations

import os
from flask import Blueprint, jsonify, request
from app.routes.studio_connections_api import _principal
from app.services.session_security import valid_csrf
from app.services.studio_object_access_pg_read import read_object_access

studio_connections_pg_write_contract_bp = Blueprint(
    'studio_connections_pg_write_contract', __name__,
    url_prefix='/api/studio/connections-pg-write-contract',
)

_ALLOWED_FIELDS = frozenset({
    'connector_type', 'connection_name', 'server_host', 'server_port',
    'database_name', 'login_username', 'password', 'encrypt_transport',
    'trust_server_certificate', 'connection_timeout_seconds',
})


def _enabled():
    return (
        os.getenv('E6E4D3C_WRITE_CONTRACT_ENABLED') == 'YES_LOCAL_ONLY'
        and os.getenv('STUDIO_OBJECT_ACCESS_PG_READ_ENABLED') == 'YES_LOCAL_ONLY'
        and os.getenv('CORE_IDENTITY_PG_DATABASE') == 'coreanalytics_c1_test'
        and os.getenv('CORE_IDENTITY_PG_HOST') in ('127.0.0.1', 'localhost', '::1')
        and os.getenv('CORE_IDENTITY_PG_PORT') == '5433'
        and os.getenv('CORE_IDENTITY_PG_USER') == 'coreanalytics_app'
    )


def _json(code, status):
    return jsonify(success=False, code=code), status


def _contract(action, connection_id=None):
    if not _enabled():
        return _json('PG_NATIVE_WRITE_DISABLED', 503)

    # The caller is exclusively obtained from server-authenticated session,
    # never from request JSON, query string, or X-Actor headers.
    try:
        actor = _principal()
    except PermissionError as exc:
        code = str(exc)
        return _json(code, 401 if code == 'AUTH_REQUIRED' else 403)

    if not valid_csrf():
        return _json('CSRF_ORIGIN_REJECTED', 403)

    # Mutations require strict JSON; do not reflect any supplied secret.
    body = request.get_json(silent=True)
    if not isinstance(body, dict):
        return _json('JSON_OBJECT_REQUIRED', 400)
    if set(body) - _ALLOWED_FIELDS:
        return _json('UNKNOWN_FIELDS', 400)
    if action == 'REKEY':
        if set(body) != {'password'} or not isinstance(body['password'], str) or not 1 <= len(body['password']) <= 1024:
            return _json('INVALID_REKEY_BODY', 400)
    elif action == 'DEACTIVATE':
        if body:
            return _json('INVALID_DEACTIVATE_BODY', 400)
    elif action == 'CREATE' and not body:
        return _json('INVALID_CREATE_BODY', 400)

    if connection_id is not None:
        try:
            result = read_object_access(actor, 'CHECK', 'CONNECTION', str(connection_id))
        except Exception as exc:
            # Fail closed; deliberately do not echo database exceptions.
            # Ownership provider may return AccessError(code, status).
            code = str(exc)
            if code in ('OBJECT_ACCESS_DENIED', 'OBJECT_ACCESS_ACTOR_INACTIVE'):
                return _json('OWNER_REQUIRED', 403)
            if code == 'OBJECT_NOT_REGISTERED':
                return _json('CONNECTION_NOT_FOUND', 404)
            return _json('AUTHORIZATION_UNAVAILABLE', 503)
        if result.get('effective_role') != 'OWNER':
            return _json('OWNER_REQUIRED', 403)

    # A future write executor MUST use a distinct least-privilege DB identity.
    # Deliberately do not call e6e4b_write_test or grant it to coreanalytics_app.
    return _json('PG_NATIVE_WRITE_EXECUTOR_NOT_PROVISIONED', 503)


@studio_connections_pg_write_contract_bp.post('')
def create_contract():
    return _contract('CREATE')


@studio_connections_pg_write_contract_bp.patch('/<uuid:connection_id>')
def update_contract(connection_id):
    return _contract('UPDATE', connection_id)


@studio_connections_pg_write_contract_bp.post('/<uuid:connection_id>/rekey')
def rekey_contract(connection_id):
    return _contract('REKEY', connection_id)


@studio_connections_pg_write_contract_bp.patch('/<uuid:connection_id>/deactivate')
def deactivate_contract(connection_id):
    return _contract('DEACTIVATE', connection_id)


@studio_connections_pg_write_contract_bp.after_request
def no_cache(response):
    response.headers['Cache-Control'] = 'no-store'
    return response
