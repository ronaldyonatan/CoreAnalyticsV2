"""E6-E4A: local-only authenticated encryption primitive for future PG vault.

No database writes, no API wiring, and no BEAM compatibility assumptions.
Secrets must never be logged or returned by list/detail endpoints.
"""
from __future__ import annotations

import base64
import os
import uuid

from cryptography.hazmat.primitives.ciphers.aead import AESGCM
from cryptography.exceptions import InvalidTag


class VaultError(RuntimeError):
    def __init__(self, code: str):
        super().__init__(code)
        self.code = code


def _require_test_gate() -> None:
    if os.getenv('E6E4_VAULT_TEST_ONLY') != 'YES_LOCAL_ONLY':
        raise VaultError('VAULT_TEST_DISABLED')
    if os.getenv('CORE_IDENTITY_PG_DATABASE') != 'coreanalytics_c1_test':
        raise VaultError('VAULT_DATABASE_NOT_APPROVED')


def _key() -> bytes:
    value = os.getenv('E6E4_VAULT_KEY_B64', '')
    try:
        if not value or len(value) != 44:
            raise ValueError('invalid length')
        key = base64.b64decode(value, validate=True)
        if len(key) != 32:
            raise ValueError('invalid key size')
        return key
    except (ValueError, UnicodeError):
        raise VaultError('VAULT_KEY_INVALID') from None


def _aad(connection_id: str, key_version: int) -> bytes:
    try:
        conn = uuid.UUID(str(connection_id))
    except (AttributeError, TypeError, ValueError):
        raise VaultError('VAULT_CONNECTION_ID_INVALID') from None
    if type(key_version) is not int or not 1 <= key_version <= 32767:
        raise VaultError('VAULT_VERSION_INVALID')
    return f'CoreAnalyticsV2|E6E4|CONNECTION|{conn}|{key_version}'.encode('ascii')


def seal(connection_id: str, secret: str, *, key_version: int = 1) -> dict:
    """Return binary-safe envelope for secure server-side persistence only."""
    _require_test_gate()
    aad = _aad(connection_id, key_version)
    if not isinstance(secret, str) or not 1 <= len(secret.encode('utf-8')) <= 4096:
        raise VaultError('VAULT_SECRET_INVALID')
    nonce = os.urandom(12)
    ciphertext = AESGCM(_key()).encrypt(nonce, secret.encode('utf-8'), aad)
    return {
        'algorithm': 'AES-256-GCM',
        'key_version': key_version,
        'nonce': nonce,
        'ciphertext': ciphertext,
    }


def unseal(connection_id: str, envelope: dict) -> str:
    """Internal-only decrypt; never expose plaintext via HTTP or logging."""
    _require_test_gate()
    if not isinstance(envelope, dict) or envelope.get('algorithm') != 'AES-256-GCM':
        raise VaultError('VAULT_ENVELOPE_INVALID')
    version = envelope.get('key_version')
    aad = _aad(connection_id, version)
    nonce, ciphertext = envelope.get('nonce'), envelope.get('ciphertext')
    if not isinstance(nonce, bytes) or len(nonce) != 12 or not isinstance(ciphertext, bytes) or len(ciphertext) < 17:
        raise VaultError('VAULT_ENVELOPE_INVALID')
    try:
        plaintext = AESGCM(_key()).decrypt(nonce, ciphertext, aad)
        return plaintext.decode('utf-8')
    except (InvalidTag, UnicodeError):
        raise VaultError('VAULT_AUTHENTICATION_FAILED') from None
