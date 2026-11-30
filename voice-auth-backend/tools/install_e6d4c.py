"""Install E6-D4C admin UUID resolver against exact E6-B source, with backup."""
from pathlib import Path
import hashlib

base = Path(__file__).resolve().parents[1]
target = base / 'app/services/studio_object_access_pg_read.py'
backup = target.with_name('studio_object_access_pg_read.py.e6d4c.bak')
old_hash = '56dbd5866a37857239bb95eaa7b98a2cf13b8004645931182ae8da0544f49442'
old = '''            cur.execute(\'\'\'SELECT EXISTS (
                             SELECT 1 FROM ca_identity.user_group_member ug
                             JOIN ca_identity.user_group g ON g.group_id=ug.group_id
                             WHERE ug.user_id=%s::uuid AND g.is_active
                             AND g.group_code=\'ADMIN\') AS is_admin\'\'\', (actor,))'''
new = '''            cur.execute(\'\'\'SELECT EXISTS (
                             SELECT 1 FROM ca_identity.user_group_member ug
                             JOIN ca_identity.user_group g ON g.group_id=ug.group_id
                             JOIN ca_studio.object_admin_group ag ON ag.group_id=g.group_id
                             WHERE ug.user_id=%s::uuid AND g.is_active
                           ) AS is_admin\'\'\', (actor,))'''
if not target.is_file():
    raise SystemExit('STOP: expected existing E6-B read provider missing')
raw = target.read_bytes()
if hashlib.sha256(raw).hexdigest() != old_hash:
    raise SystemExit('STOP: local read provider differs from reviewed E6-B baseline; no changes made')
if backup.exists():
    raise SystemExit('STOP: backup already exists; no changes made')
source = raw.decode('utf-8')
if source.count(old) != 1:
    raise SystemExit('STOP: admin query signature mismatch; no changes made')
result = source.replace(old, new)
compile(result, str(target), 'exec')
backup.write_bytes(raw)
target.write_text(result)
print('PASS: backed up original at', backup)
print('PASS: installed UUID-based admin resolver; BEAM remains default')
