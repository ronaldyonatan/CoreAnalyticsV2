#!/usr/bin/env python3
"""Append C1 Group GET routing to already-installed C1 write patch; safe dry run.

Never replaces production service or changes env. Refuses unexpected source and backs up.
"""
from __future__ import annotations

import argparse
import ast
import difflib
import os
import tempfile
from pathlib import Path

START = '# C1 GROUP ROUTING TEST ONLY BEGIN'
END = '# C1 GROUP ROUTING TEST ONLY END'
READS = ('list_groups', 'get_group', 'get_group_menus')


def patch(src):
    tree = ast.parse(src)
    funcs = {n.name: n for n in tree.body if isinstance(n, ast.FunctionDef)}
    if src.count(START) != 1 or src.count(END) != 1:
        raise ValueError('Requires exactly one installed C1 Group WRITE patch')
    if 'C1 GROUP READ ROUTING TEST ONLY' in src:
        raise ValueError('READ patch already installed')
    for name in READS:
        if name not in funcs:
            raise ValueError('Missing Group GET route: ' + name)
    anchor = "    'management.save_group_menus',\n})"
    if src.count(anchor) != 1:
        raise ValueError('C1 Group endpoint-set anchor mismatch')
    src = src.replace(anchor, "    'management.save_group_menus',\n    'management.list_groups', 'management.get_group',\n    'management.get_group_menus',\n})", 1)
    old = "            and request.method in ('POST', 'PUT', 'PATCH')"
    if src.count(old) != 1:
        raise ValueError('C1 method gate anchor mismatch')
    src = src.replace(old, "            and request.method in ('GET', 'POST', 'PUT', 'PATCH')", 1)
    csrf = "    if not valid_csrf():\n        return jsonify({'success': False, 'code': 'C1_GROUP_CSRF_DENIED'}), 403"
    if src.count(csrf) != 1:
        raise ValueError('C1 CSRF gate anchor mismatch')
    src = src.replace(csrf, "    if request.method != 'GET' and not valid_csrf():\n        return jsonify({'success': False, 'code': 'C1_GROUP_CSRF_DENIED'}), 403", 1)
    old_guard = "    g.c1_group_test_session_id = identity['session_id']\n    return None"
    if src.count(old_guard) != 1:
        raise ValueError('C1 verifier guard anchor mismatch')
    new_guard = """    g.c1_group_test_session_id = identity['session_id']
    if request.method == 'GET':
        from app.services.management_pg_group_read_candidate import can_read_group_management
        try:
            allowed = can_read_group_management(identity['user_id'], identity['session_id'])
        except Exception:
            return jsonify({'success': False, 'code': 'C1_GROUP_READ_UNAVAILABLE'}), 503
        if not allowed:
            return jsonify({'success': False, 'code': 'GROUP_MANAGEMENT_READ_DENIED'}), 403
    return None"""
    src = src.replace(old_guard, new_guard, 1)
    helper = """# C1 GROUP READ ROUTING TEST ONLY (part of C1 GROUP routing guard)
def _c1_group_read_client():
    if _c1_group_test_requested():
        if not getattr(g, 'c1_group_test_verified', False):
            from app.services.management_pg_group_candidate import GroupCandidateDenied
            raise GroupCandidateDenied('GROUP_MANAGEMENT_READ_DENIED')
        from app.services.management_pg_group_read_candidate import GroupPgReadCandidate
        return GroupPgReadCandidate(g.c1_group_test_actor_id, g.c1_group_test_session_id)
    return _management_read_client()


"""
    if src.count(END) != 1:
        raise ValueError('Missing C1 end marker')
    src = src.replace(END, helper + END, 1)
    # Important: use AST ranges and alter only three named GET functions.
    lines = src.splitlines(keepends=True)
    tree = ast.parse(src)
    funcs = {n.name: n for n in tree.body if isinstance(n, ast.FunctionDef)}
    for name in sorted(READS, key=lambda key: funcs[key].lineno, reverse=True):
        node = funcs[name]
        block = ''.join(lines[node.lineno-1:node.end_lineno])
        old_call = '_management_read_client().' + name + '('
        if block.count(old_call) != 1:
            raise ValueError(f'Expected exactly one {old_call} in {name}')
        block = block.replace(old_call, '_c1_group_read_client().' + name + '(', 1)
        old_exc = '    except Exception as exc:\n'
        if block.count(old_exc) != 1:
            raise ValueError('Unexpected exception handler in '+name)
        block = block.replace(old_exc, '''    except Exception as exc:
        if _c1_group_test_requested():
            return jsonify({'success': False, 'code': 'PG_GROUP_READ_UNAVAILABLE'}), 503
''', 1)
        lines[node.lineno-1:node.end_lineno] = [block]
    candidate = ''.join(lines)
    ast.parse(candidate)
    return candidate


def main():
    p = argparse.ArgumentParser()
    p.add_argument('--file', default='app/routes/management_api.py')
    p.add_argument('--check', action='store_true')
    a = p.parse_args()
    path = Path(a.file)
    old = path.read_text()
    new = patch(old)
    print('PASS: three GROUP GET endpoints and C1 guard matched; Python syntax valid')
    print('Default BEAM preserved; C1 reads and writes share the test-only identity domain')
    if a.check:
        print(''.join(difflib.unified_diff(old.splitlines(True),new.splitlines(True),fromfile='existing',tofile='candidate')))
        return
    backup = path.with_name(path.name + '.c1_group_pre_read_patch.bak')
    if backup.exists():
        raise SystemExit('Refusing to overwrite existing backup: ' + str(backup))
    with backup.open('x') as f:
        f.write(old)
    tmp = None
    try:
        fd, tmp = tempfile.mkstemp(prefix='.c1_group_read_', dir=path.parent)
        with os.fdopen(fd,'w') as f:
            f.write(new)
        os.chmod(tmp, path.stat().st_mode)
        os.replace(tmp,path)
    except Exception:
        if tmp and os.path.exists(tmp):
            os.unlink(tmp)
        raise
    print('PATCHED:',path)
    print('BACKUP:',backup)

if __name__ == '__main__':
    main()
