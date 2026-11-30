"""Phase 3G-C1-A offline checks: requires no database or environment secrets."""
import ast
import os
from pathlib import Path
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
MODULE = ROOT / 'app/services/management_pg_write_repository.py'
ROUTES = ROOT / 'app/routes/management_api.py'

src = MODULE.read_text()
tree = ast.parse(src)
assert 'UPDATE ca_identity.user_account' in src
assert 'UPDATE ca_identity.user_session' in src
assert 'INSERT INTO ca_identity.activity_event' in src
assert 'FOR UPDATE' in src
assert 'SELF_DEACTIVATION_FORBIDDEN' in src
assert 'CORE_IDENTITY_PG_MANAGEMENT_C1_WRITE' in src
assert 'MAX(' not in src.upper()
print('PASS: repository parses; transactional user/session/audit SQL present')

# Integration is intentionally absent. The existing route guard must remain.
routes = ROUTES.read_text()
assert 'PG_MANAGEMENT_WRITE_DISABLED' in routes
assert 'if request.method != \'GET\':' in routes
assert 'management_pg_write_repository' not in routes
print('PASS: Phase 3G-B HTTP write-block remains untouched')

from app.services.management_pg_write_repository import (
    c1_write_enabled, _validate_profile, _valid_uuid, _actor,
    C1InvalidInput, C1WriteDisabled, _write_conn,
)
with patch.dict(os.environ, {}, clear=True):
    assert not c1_write_enabled()
    try:
        with _write_conn():
            raise AssertionError('should not enter')
    except C1WriteDisabled:
        pass
print('PASS: default write gate denies any database connection')

with patch.dict(os.environ, {
    'CORE_IDENTITY_PG_MANAGEMENT_C1_WRITE': 'YES_LOCAL_ONLY',
    'CORE_IDENTITY_PG_MANAGEMENT_READ_PROVIDER': 'postgres',
    'CORE_IDENTITY_PASSWORD_PROVIDER': 'postgres',
    'CORE_IDENTITY_PG_ENABLE_WRITES': 'YES_LOCAL_ONLY',
    'CORE_IDENTITY_PG_HOST': '127.0.0.1',
    'CORE_IDENTITY_PG_PORT': '5433',
    'CORE_IDENTITY_PG_DATABASE': 'coreanalytics',
    'CORE_IDENTITY_PG_USER': 'coreanalytics_app',
}, clear=True):
    assert c1_write_enabled()
    os.environ['CORE_IDENTITY_PG_HOST'] = '10.0.0.1'
    assert not c1_write_enabled()
print('PASS: C1 flag requires explicitly configured localhost preview')

assert _validate_profile(' Ada ', ' A@EXAMPLE.COM ') == ('Ada', 'A@EXAMPLE.COM', 'a@example.com')
for display, email in [('', 'x@example.com'), ('x'*201, 'x@example.com'), ('ok', ''), ('ok', 'bad')]:
    try:
        _validate_profile(display, email)
        raise AssertionError('invalid input accepted')
    except C1InvalidInput:
        pass
uid = '11111111-1111-1111-1111-111111111111'
assert _valid_uuid(uid) == uid
try:
    _actor(uid, uid, self_disable=True)
    raise AssertionError('self-disable accepted')
except C1InvalidInput:
    pass
print('PASS: email normalization, invalid input, self-deactivation rejected')
print('C1-A OFFLINE RESULT: PASS (no DB connections/writes)')
