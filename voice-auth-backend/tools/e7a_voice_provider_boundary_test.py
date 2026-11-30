"""Offline behavioral checks for the E7-A provider split guard; no Flask/DB needed."""
from __future__ import annotations
import ast
import os
import pathlib
import sys
from unittest.mock import patch

ROOT = pathlib.Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from app.services.identity_provider import beam_voice_allowed


def isolated_function(path: str, name: str, namespace: dict):
    """Execute only a specified function from source without importing Flask/model."""
    tree = ast.parse((ROOT / path).read_text())
    node = next(x for x in tree.body if isinstance(x, (ast.FunctionDef, ast.AsyncFunctionDef)) and x.name == name)
    node.decorator_list = []
    module = ast.fix_missing_locations(ast.Module(body=[node], type_ignores=[]))
    exec(compile(module, str(ROOT / path), 'exec'), namespace)
    return namespace[name]


def main():
    with patch.dict(os.environ, {'CORE_IDENTITY_PASSWORD_PROVIDER': 'beam'}, clear=True):
        assert beam_voice_allowed() is True
    with patch.dict(os.environ, {'CORE_IDENTITY_PASSWORD_PROVIDER': 'postgres',
                                 'CORE_IDENTITY_PG_ENABLE_WRITES': 'YES_LOCAL_ONLY',
                                 'CORE_IDENTITY_PG_HOST': '127.0.0.1'}, clear=True):
        assert beam_voice_allowed() is False
    with patch.dict(os.environ, {'CORE_IDENTITY_PASSWORD_PROVIDER': 'unexpected'}, clear=True):
        try:
            beam_voice_allowed()
            raise AssertionError('Invalid config should fail closed')
        except RuntimeError:
            pass
    print('PASS: BEAM default allowed; PostgreSQL preview blocked; invalid config fails closed')

    route = isolated_function('app/routes/voice_auth_api.py', '_prevent_cross_provider_voice', {
        'beam_voice_allowed': beam_voice_allowed,
        'jsonify': lambda **value: value,
    })
    with patch.dict(os.environ, {'CORE_IDENTITY_PASSWORD_PROVIDER': 'beam'}, clear=True):
        assert route() is None
    with patch.dict(os.environ, {'CORE_IDENTITY_PASSWORD_PROVIDER': 'postgres',
                                 'CORE_IDENTITY_PG_ENABLE_WRITES': 'YES_LOCAL_ONLY'}, clear=True):
        assert route() == ({'success': False, 'code': 'PG_VOICE_NOT_MIGRATED'}, 503)
    with patch.dict(os.environ, {'CORE_IDENTITY_PASSWORD_PROVIDER': 'invalid'}, clear=True):
        assert route() == ({'success': False, 'code': 'IDENTITY_CONFIG_ERROR'}, 503)
    print('PASS: voice endpoints guarded before speaker verification or BEAM lookup')

    # Check the actual session issuer blocks the cross-provider path before
    # minting tokens or invoking either DB backend.
    class NoCall:
        def __getattr__(self, name):
            raise AssertionError('Session backend unexpectedly reached: ' + name)
    import secrets
    issuer = isolated_function('app/services/session_security.py', 'issue_session', {
        'beam_voice_allowed': beam_voice_allowed,
        'pg_password_enabled': lambda: True,
        'secrets': NoCall(),
    })
    with patch.dict(os.environ, {'CORE_IDENTITY_PASSWORD_PROVIDER': 'postgres',
                                 'CORE_IDENTITY_PG_ENABLE_WRITES': 'YES_LOCAL_ONLY'}, clear=True):
        try:
            issuer(None, 'synthetic-user', 'VOICE')
            raise AssertionError('Cross-provider session unexpectedly allowed')
        except RuntimeError as exc:
            assert 'not migrated' in str(exc)
    print('PASS: direct VOICE session creation blocked before token generation')
    print('RESULT: E7-A1 VOICE PROVIDER ISOLATION PASS (OFFLINE; NO DATA WRITES)')


if __name__ == '__main__':
    main()
