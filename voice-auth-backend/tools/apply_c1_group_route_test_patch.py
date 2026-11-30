#!/usr/bin/env python3
"""Apply test-only C1 native Group routing to the user's local management_api.py.

No production source bundled. Checks anchors, creates backup, writes atomically.
Use --check to print diff without modifying the local file.
"""
from __future__ import annotations
import argparse
import ast
import difflib
import os
from pathlib import Path
import re
import tempfile

START = '# C1 GROUP ROUTING TEST ONLY BEGIN'
END = '# C1 GROUP ROUTING TEST ONLY END'
CALLS = (
    'save_user_groups', 'create_group', 'update_group', 'set_group_active', 'save_group_menus'
)
ROUTE_FUNCS = ('save_user_groups', 'create_group', 'update_group', 'set_group_status', 'save_group_menus')

INSERT = '''# C1 GROUP ROUTING TEST ONLY BEGIN
# Independent database and session domain. Not a production migration.
_C1_GROUP_ROUTE_ENDPOINTS = frozenset({
    'management.save_user_groups', 'management.create_group',
    'management.update_group', 'management.set_group_status',
    'management.save_group_menus',
})


def _c1_group_test_requested():
    return (os.getenv('CORE_C1_GROUP_CANDIDATE') == 'YES_LOCAL_TEST_ONLY'
            and request.method in ('POST', 'PUT', 'PATCH')
            and request.endpoint in _C1_GROUP_ROUTE_ENDPOINTS)


def _c1_group_test_guard():
    from app.services.management_pg_group_candidate import _candidate_enabled
    from app.services.management_pg_group_test_session_verifier import verify_pg_test_session
    from app.services.session_security import valid_csrf
    if not _candidate_enabled():
        return jsonify({'success': False, 'code': 'C1_GROUP_CANDIDATE_DISABLED'}), 503
    if (request.host not in ('localhost:5011', '127.0.0.1:5011')
            or request.remote_addr not in ('127.0.0.1', '::1')):
        return jsonify({'success': False, 'code': 'C1_GROUP_LOCAL_ONLY'}), 403
    if not valid_csrf():
        return jsonify({'success': False, 'code': 'C1_GROUP_CSRF_DENIED'}), 403
    cookie = request.cookies.get('core_session', '')
    if not cookie.startswith('pg.'):
        return jsonify({'success': False, 'code': 'SESSION_INVALID'}), 401
    try:
        identity = verify_pg_test_session(cookie)
    except Exception:
        return jsonify({'success': False, 'code': 'SESSION_UNAVAILABLE'}), 503
    if (not isinstance(identity, dict)
            or identity.get('database') != 'coreanalytics_c1_test'
            or not identity.get('user_id') or not identity.get('session_id')):
        return jsonify({'success': False, 'code': 'SESSION_INVALID'}), 401
    g.c1_group_test_verified = True
    g.c1_group_test_actor_id = identity['user_id']
    g.c1_group_test_session_id = identity['session_id']
    return None


def _c1_group_route_call(method, **kwargs):
    if _c1_group_test_requested():
        from app.services.management_pg_group_candidate import (
            GroupCandidateDenied, pg_group_candidate,
        )
        if not getattr(g, 'c1_group_test_verified', False):
            raise GroupCandidateDenied('GROUP_MANAGEMENT_WRITE_DENIED')
        return getattr(pg_group_candidate, method)(
            **kwargs, actor_id=g.c1_group_test_actor_id,
            session_id=g.c1_group_test_session_id,
        )
    return getattr(core_api, method)(**kwargs)


# C1 GROUP ROUTING TEST ONLY END


'''

ERRORS = '''    except GroupCandidateDisabled:
        return jsonify({'success': False, 'code': 'C1_GROUP_CANDIDATE_DISABLED'}), 503
    except GroupCandidateDenied:
        return jsonify({'success': False, 'code': 'GROUP_MANAGEMENT_WRITE_DENIED'}), 403
    except GroupCandidateInvalid as exc:
        return jsonify({'success': False, 'code': str(exc)}), 400

'''

IMPORT = '''from app.services.management_pg_group_candidate import (
    GroupCandidateDisabled, GroupCandidateDenied, GroupCandidateInvalid,
)

'''


def patch(src):
    if START in src or END in src:
        raise ValueError('Patch marker already present; refusing to apply twice')
    try:
        tree = ast.parse(src)
    except SyntaxError as exc:
        raise ValueError(f'Existing source is not valid Python: {exc}') from exc
    names = {n.name: n for n in tree.body if isinstance(n, (ast.FunctionDef, ast.AsyncFunctionDef))}
    if any(x not in names for x in ROUTE_FUNCS):
        raise ValueError('Missing one of the five required route functions')
    if 'management_bp' not in src or 'def _guard_pg_management():' not in src:
        raise ValueError('Expected existing management blueprint guard not found')
    marker = '@management_bp.before_request\ndef _guard_pg_management():'
    if src.count(marker) != 1:
        raise ValueError('Expected exactly one existing PG management guard')
    # Source code changes are restricted to verified line spans, not global
    # search-and-replace on unrelated route functions.
    lines = src.splitlines(keepends=True)
    for name in sorted(ROUTE_FUNCS, key=lambda n: names[n].lineno, reverse=True):
        node = names[name]
        start, end = node.lineno - 1, node.end_lineno
        block = ''.join(lines[start:end])
        expected = 'core_api.' + ('set_group_active' if name == 'set_group_status' else name) + '('
        if block.count(expected) != 1:
            raise ValueError(f'Expected exactly one {expected} in {name}')
        if block.count('    except Exception as exc:\n') != 1:
            raise ValueError(f'Expected exactly one exception handler in {name}')
        block = block.replace(expected, '_c1_group_route_call(' + ('set_group_active' if name == 'set_group_status' else name) + ', ', 1)
        # Operation argument is an ordinary Python literal string.
        op = 'set_group_active' if name == 'set_group_status' else name
        block = block.replace('_c1_group_route_call(' + op + ', ', '_c1_group_route_call("' + op + '", ', 1)
        handler = '    except Exception as exc:\n'
        block = block.replace(handler, ERRORS + handler + '''        if _c1_group_test_requested():
            return jsonify({'success': False, 'code': 'PG_GROUP_WRITE_UNAVAILABLE'}), 503
''', 1)
        lines[start:end] = [block]
    src2 = ''.join(lines)
    src2 = src2.replace(marker, INSERT + marker, 1)
    guard_marker = '''def _guard_pg_management():
    # Fail closed if PG preview is explicitly requested but misconfigured.
'''
    if src2.count(guard_marker) != 1:
        raise ValueError('Guard body differs from approved baseline')
    src2 = src2.replace(guard_marker, '''def _guard_pg_management():
    if _c1_group_test_requested():
        return _c1_group_test_guard()
    # Fail closed if PG preview is explicitly requested but misconfigured.
''', 1)
    anchor = 'management_bp = Blueprint('
    if src2.count(anchor) != 1:
        raise ValueError('Management blueprint anchor not unique')
    src2 = src2.replace(anchor, IMPORT + anchor, 1)
    ast.parse(src2)
    return src2


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--file', default='app/routes/management_api.py')
    parser.add_argument('--check', action='store_true', help='Dry-run only: never write')
    args = parser.parse_args()
    path = Path(args.file)
    original = path.read_text()
    changed = patch(original)
    print('PASS: 5 route calls and existing guard matched; generated source syntax valid')
    print('BEAM default unchanged; PG candidate requires explicit local-test flag')
    if args.check:
        diff = difflib.unified_diff(original.splitlines(True), changed.splitlines(True), fromfile='existing', tofile='candidate')
        print(''.join(diff))
        return
    backup = path.with_name(path.name + '.c1_group_prepatch.bak')
    if backup.exists():
        raise SystemExit(f'Refusing to replace existing backup: {backup}')
    with backup.open('x') as f:
        f.write(original)
    temp_name = None
    try:
        fd, temp_name = tempfile.mkstemp(prefix='.c1_group_', dir=path.parent)
        with os.fdopen(fd, 'w') as f:
            f.write(changed)
        os.chmod(temp_name, path.stat().st_mode)
        os.replace(temp_name, path)
    except Exception:
        if temp_name and os.path.exists(temp_name):
            os.unlink(temp_name)
        raise
    print(f'PATCHED: {path}')
    print(f'BACKUP: {backup}')


if __name__ == '__main__':
    main()
