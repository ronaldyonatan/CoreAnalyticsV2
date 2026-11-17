"""Data Studio metadata through BEAM; encrypt credentials before transmission."""
import base64
import os
import re
from cryptography.fernet import Fernet
from app.services.studio_object_access import require_access, visible_rows
from app.clients.core_api_client import core_api, CoreApiError


class ConnectionMetadataError(RuntimeError):
    def __init__(self, code, status=503):
        super().__init__(code)
        self.status = status


# Only fixed codes may leave this boundary; raw BEAM/SQL errors can contain data.
_PUBLIC_METADATA_ERRORS = {
    'INTEGRATION_ACTOR_INVALID': ('TYPESENSE_METADATA_ACTOR_INVALID', 403),
    'INTEGRATION_CONNECTION_INVALID': ('TYPESENSE_METADATA_POLICY_MISMATCH', 409),
    'INTEGRATION_SECRET_REQUIRED': ('TYPESENSE_METADATA_SECRET_REQUIRED', 400),
    'INTEGRATION_CONNECTION_DENIED': ('TYPESENSE_METADATA_ACCESS_DENIED', 403),
    'STUDIO_CONNECTION_DUPLICATE': ('STUDIO_CONNECTION_DUPLICATE', 409),
    'UQ_studio_connection_name': ('STUDIO_CONNECTION_DUPLICATE', 409),
    'STUDIO_CONNECTION_CREATE_FAILED': ('STUDIO_CONNECTION_CREATE_FAILED', 503),
    'MODE_NOT_SUPPORTED': ('STUDIO_CONNECTION_GATEWAY_UNSUPPORTED', 503),
    'UNSUPPORTED_MODE': ('STUDIO_CONNECTION_GATEWAY_UNSUPPORTED', 503),
}
_SQL_METADATA_ERRORS = (
    ('cannot insert duplicate key', 'STUDIO_CONNECTION_DUPLICATE', 409),
    ('violation of unique key constraint', 'STUDIO_CONNECTION_DUPLICATE', 409),
    ('invalid column name', 'STUDIO_CONNECTION_SCHEMA_MISMATCH', 503),
    ('invalid object name', 'STUDIO_CONNECTION_SCHEMA_MISMATCH', 503),
    ('cannot insert the value null', 'STUDIO_CONNECTION_SCHEMA_MISMATCH', 503),
    ('could not find stored procedure', 'STUDIO_CONNECTION_GATEWAY_UNSUPPORTED', 503),
    ('check constraint', 'STUDIO_CONNECTION_CONSTRAINT_REJECTED', 409),
    ('execute permission was denied', 'STUDIO_CONNECTION_METADATA_DENIED', 403),
)


def _metadata_failure(value):
    for source, (code, status) in _PUBLIC_METADATA_ERRORS.items():
        if re.search(r'(?<![A-Z0-9_])' + source + r'(?![A-Z0-9_])', str(value)):
            return ConnectionMetadataError(code, status)
    for phrase, code, status in _SQL_METADATA_ERRORS:
        if phrase in str(value).lower():
            return ConnectionMetadataError(code, status)
    return ConnectionMetadataError('METADATA_UNAVAILABLE')


def _cipher():
    key = os.environ.get('STUDIO_FERNET_KEY', '').strip()
    if not key:
        raise ConnectionMetadataError('STUDIO_CONNECTION_ENCRYPTION_UNAVAILABLE')
    try:
        return Fernet(key.encode('ascii'))
    except (ValueError, UnicodeError):
        raise ConnectionMetadataError('STUDIO_CONNECTION_ENCRYPTION_UNAVAILABLE') from None


def _rows(response):
    if not isinstance(response, dict):
        raise RuntimeError('Invalid BEAM response')
    data = response.get('data', response)
    if isinstance(data, list):
        return data
    if isinstance(data, dict):
        return [data]
    raise RuntimeError('Invalid BEAM data')


def _success(response, code):
    try:
        rows = _rows(response)
    except RuntimeError:
        raise _metadata_failure(response) from None
    if not rows or not isinstance(rows[0], dict) or rows[0].get('success') not in (True, 1) or rows[0].get('code') != code:
        raise _metadata_failure(rows[0] if rows else response)
    return rows[0]


def list_connections(user_id):
    rows = _rows(core_api.list_studio_connections(user_id=user_id))
    return [{k: v for k, v in row.items() if k not in ('encrypted_password', 'password', 'password_base64', 'EncryptedPasswordBase64')} for row in visible_rows(user_id, 'CONNECTION', rows, 'connection_id')]


def create_connection(user_id, body):
    secret = _cipher().encrypt(body['password'].encode('utf-8'))
    payload = {k: v for k, v in body.items() if k != 'password'}
    payload['encrypted_password_base64'] = base64.b64encode(secret).decode('ascii')
    payload['encryption_key_version'] = 1
    try:
        return _success(core_api.create_studio_connection(user_id=user_id, record=payload), 'STUDIO_CONNECTION_CREATED')
    except CoreApiError as exc:
        raise _metadata_failure(exc) from None


def set_connection_active(user_id, connection_id, active):
    require_access(user_id, 'CONNECTION', connection_id, 'edit')
    return _success(core_api.set_studio_connection_active(user_id=user_id, connection_id=connection_id, active=active), 'STUDIO_CONNECTION_STATUS_UPDATED')


def update_connection(user_id, connection_id, body):
    require_access(user_id, 'CONNECTION', connection_id, 'edit')
    payload = {k: v for k, v in body.items() if k != 'password'}
    if body.get('password'):
        secret = _cipher().encrypt(body['password'].encode('utf-8'))
        payload['encrypted_password_base64'] = base64.b64encode(secret).decode('ascii')
        payload['encryption_key_version'] = 1
    try:
        return _success(core_api.update_studio_connection(user_id=user_id, connection_id=connection_id, record=payload), 'STUDIO_CONNECTION_UPDATED')
    except CoreApiError as exc:
        raise _metadata_failure(exc) from None
