"""Fail-closed E6-B installer for one existing Ownership service file.

Only applies to the exact source archived and reviewed with this candidate.
Backs up first, does not touch env, DB, or any services.
"""
from pathlib import Path
import hashlib
import py_compile

root = Path(__file__).resolve().parents[1]
path = root / 'app/services/studio_object_access.py'
backup = path.with_suffix('.py.e6b.original.bak')
expected = '8131cc0b98abd8d37934af44f70f9392faf6adf115c809a7998bc2c61a146aec'
original = path.read_bytes()
checksum = hashlib.sha256(original).hexdigest()
if checksum != expected:
    raise SystemExit('STOP: Local studio_object_access.py differs from reviewed source; nothing changed.')
if backup.exists():
    raise SystemExit('STOP: Backup file exists; nothing changed.')
anchor = '''def execute(actor_user_id: str, action: str, object_type: str, object_id: Any,
            *, principal_type: str | None = None, principal_id: Any = None,
            access_role: str | None = None, new_owner_user_id: Any = None) -> dict[str, Any]:
'''
addition = '''    provider = os.environ.get('STUDIO_OBJECT_ACCESS_PROVIDER', 'beam').strip().lower()
    if provider == 'postgres':
        # E6-B read-only opt-in; mutation disabled until migration is complete.
        if str(action or '').upper() not in {'GET', 'CHECK'}:
            raise AccessError('PG_OWNERSHIP_WRITE_DISABLED', 503)
        from app.services.studio_object_access_pg_read import read_object_access
        return read_object_access(actor_user_id, action, object_type, object_id)
    if provider != 'beam':
        raise AccessError('OBJECT_ACCESS_PROVIDER_INVALID', 503)
'''
source = original.decode('utf-8')
if source.count(anchor) != 1:
    raise SystemExit('STOP: Anchor missing or duplicated; nothing changed.')
revised = source.replace(anchor, anchor + addition).encode('utf-8')
try:
    compile(revised.decode('utf-8'), str(path), 'exec')
except SyntaxError as exc:
    raise SystemExit(f'STOP: Candidate invalid: {exc}')
backup.write_bytes(original)
path.write_bytes(revised)
print('PASS: Source backup:', backup)
print('PASS: Ownership read-only opt-in patch installed')
print('PASS: BEAM remains default; no flags changed')
