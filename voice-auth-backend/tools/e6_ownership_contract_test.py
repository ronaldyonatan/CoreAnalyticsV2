"""Offline ownership role precedence test: no DB/network access."""
from app.services.studio_object_access_pg_read import resolve_effective_role

actor = 'aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa'
owner = 'bbbbbbbb-bbbb-4bbb-bbbb-bbbbbbbbbbbb'
group = 'cccccccc-cccc-4ccc-cccc-cccccccccccc'
shares = [{'principal_type': 'GROUP', 'principal_id': group, 'access_role': 'VIEWER'},
          {'principal_type': 'USER', 'principal_id': actor, 'access_role': 'EDITOR'}]
assert resolve_effective_role(owner, owner, False, [], set()) == 'OWNER'
assert resolve_effective_role(owner, owner, True, [], set()) == 'OWNER'
assert resolve_effective_role(actor, owner, True, shares, {group}) == 'ADMIN'
assert resolve_effective_role(actor, owner, False, shares, {group}) == 'EDITOR'
assert resolve_effective_role(actor, owner, False, shares[:1], {group}) == 'VIEWER'
assert resolve_effective_role(actor, owner, False, [], set()) is None
print('PASS: E6 Ownership role resolution contract (offline)')
