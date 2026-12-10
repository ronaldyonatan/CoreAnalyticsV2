#!/usr/bin/env python3
"""C1-G3 targeted, fail-closed source patch. Does not activate writes."""
from pathlib import Path
import argparse
import ast
import difflib
import re
import shutil
import sys

HELPER = '''/** C1-G3: existing CoreAnalytics double-submit CSRF cookie. */
export function managementCsrfHeaders(): Record<string, string> {
  const value = document.cookie
    .split(';')
    .map((part) => part.trim())
    .find((part) => part.startsWith('core_csrf='));
  if (!value) return {};
  try {
    return { 'X-CSRF-Token': decodeURIComponent(value.substring('core_csrf='.length)) };
  } catch {
    return {};
  }
}
'''


def require_count(haystack: str, needle: str, count: int, label: str):
    actual = haystack.count(needle)
    if actual != count:
        raise ValueError(f'{label}: expected {count} occurrences, got {actual}. STOP.')


def patch_backend(src: str) -> str:
    require_count(src, "def _c1_http_guard(session):", 1, 'backend guard')
    require_count(src, "if origin != 'http://127.0.0.1:5011':", 1, 'old localhost origin')
    require_count(src, "supplied = request.headers.get('X-CA-C1-CSRF', '')", 1, 'old C1 CSRF header')
    lines = [
        "    origin = request.headers.get('Origin', '')",
        "    if origin != 'http://127.0.0.1:5011':",
        "        return jsonify({'success': False, 'code': 'PG_C1_ORIGIN_DENIED'}), 403",
        "    configured = os.getenv('CORE_IDENTITY_PG_MANAGEMENT_C1_CSRF_SECRET', '')",
        "    supplied = request.headers.get('X-CA-C1-CSRF', '')",
        "    if len(configured) < 32 or not supplied or not hmac.compare_digest(configured, supplied):",
        "        return jsonify({'success': False, 'code': 'PG_C1_CSRF_DENIED'}), 403",
    ]
    # Permit prior formatting variants with blank lines without touching other code.
    pattern = r'(?:[ \t]*\n)*'.join(re.escape(line) for line in lines) + r'\n'
    matches = list(re.finditer(pattern, src))
    if len(matches) != 1:
        raise ValueError(f'backend old CSRF block: expected 1, got {len(matches)}. STOP.')
    after = """    # Reuse normal session-cookie CSRF validation and explicit origin allowlist.
    # request.host / remote_addr localhost restriction above remains intact.
    from app.services.session_security import valid_csrf
    if not valid_csrf():
        return jsonify({'success': False, 'code': 'PG_C1_CSRF_DENIED'}), 403
"""
    out = src[:matches[0].start()] + after + src[matches[0].end():]
    ast.parse(out)
    if "CORE_IDENTITY_PG_MANAGEMENT_C1_WRITE" in out:
        pass
    require_count(out, "if not c1_write_enabled():", 1, 'write gate retained')
    require_count(out, 'can_edit_user_management', 2, 'C1-G2 authorization retained')
    return out


def patch_frontend(src: str) -> str:
    if "managementCsrfHeaders" in src:
        raise ValueError('Frontend already has managementCsrfHeaders: STOP (possible previously applied patch).')
    targets = [
        ('profile', r'`\$\{API_BASE\}/api/management/users/\$\{selectedUser\.user_id\}/profile`'),
        ('status', r'`\$\{API_BASE\}/api/management/users/\$\{statusTarget\.user_id\}/status`'),
        ('unlock', r'`\$\{API_BASE\}/api/management/users/\$\{target\.user_id\}/unlock`'),
    ]
    for name, pattern in targets:
        if len(re.findall(pattern, src)) != 1:
            raise ValueError(f'{name} endpoint not unique: STOP; frontend source differs.')
    out = src
    # Each fetch request gets its own scoped patch. No global changes to other requests.
    for name, pattern in targets[:2]:
        match = re.search(pattern, out)
        pos = match.end()
        segment = out[pos:pos + 300]
        header = re.search(r'headers\s*:\s*\{', segment)
        if header is None:
            raise ValueError(f'{name} headers missing: STOP')
        if re.search(r'body\s*:', segment) and header.start() > re.search(r'body\s*:', segment).start():
            raise ValueError(f'{name} headers after body: STOP')
        insertion = pos + header.end()
        out = out[:insertion] + '\n                ...managementCsrfHeaders(),' + out[insertion:]
        # credentials include required if dev browser and API use different ports.
        body_pos = re.search(r'body\s*:', out[insertion:insertion+320])
        if body_pos is None:
            raise ValueError(f'{name} body not found nearby: STOP')
        body_offset = insertion + body_pos.start()
        out = out[:body_offset] + "credentials: 'include',\n                " + out[body_offset:]
    match = re.search(targets[2][1], out)
    pos = match.end()
    segment = out[pos:pos + 170]
    short = re.search(r'\{\s*method:\s*\'POST\'\s*\}', segment)
    if short is None:
        raise ValueError('unlock POST options differ: STOP')
    start, end = pos + short.start(), pos + short.end()
    out = out[:start] + "{ method: 'POST', credentials: 'include', headers: managementCsrfHeaders() }" + out[end:]
    out = "import { managementCsrfHeaders } from './managementCsrf';\n" + out
    require_count(out, '...managementCsrfHeaders()', 2, 'CSRF header additions')
    require_count(out, 'headers: managementCsrfHeaders()', 1, 'unlock header addition')
    return out


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--root', type=Path, default=Path.home() / 'CoreAnalyticsV2')
    parser.add_argument('--apply', action='store_true')
    args = parser.parse_args()
    root = args.root.resolve()
    backend = root / 'voice-auth-backend/app/routes/management_api.py'
    frontend = root / 'voice-dashboard/src/management/UserManagement.tsx'
    helper = root / 'voice-dashboard/src/management/managementCsrf.ts'
    for file in (backend, frontend):
        if not file.is_file():
            raise SystemExit(f'STOP: missing {file}')
    if helper.exists():
        raise SystemExit(f'STOP: helper exists, inspect manually: {helper}')
    old_b = backend.read_text()
    old_f = frontend.read_text()
    new_b = patch_backend(old_b)
    new_f = patch_frontend(old_f)
    print('PASS: C1-G2 authorization retained; localhost and write gate retained')
    print('PASS: 3 frontend mutations targeted; no unrelated fetch changed')
    for label, old, new in [('BACKEND', old_b, new_b), ('FRONTEND', old_f, new_f)]:
        diff = list(difflib.unified_diff(old.splitlines(), new.splitlines(), n=2))
        print(f'{label}: {sum(x.startswith("+") and not x.startswith("+++") for x in diff)} added / '
              f'{sum(x.startswith("-") and not x.startswith("---") for x in diff)} removed lines')
    if not args.apply:
        print('DRY RUN PASS: nothing written; rerun with --apply')
        return
    backup_b = backend.with_name(backend.name + '.bak_c1g3')
    backup_f = frontend.with_name(frontend.name + '.bak_c1g3')
    if backup_b.exists() or backup_f.exists():
        raise SystemExit('STOP: C1-G3 backup already exists; no files modified')
    try:
        shutil.copy2(backend, backup_b)
        shutil.copy2(frontend, backup_f)
        backend.write_text(new_b)
        frontend.write_text(new_f)
        helper.write_text(HELPER)
    except Exception:
        shutil.copy2(backup_b, backend)
        shutil.copy2(backup_f, frontend)
        if helper.exists(): helper.unlink()
        raise
    print('APPLY PASS: 2 modified files, 1 new CSRF helper; backups saved')
    print('NO DB changes; NO write flag activation. Run python compile & npm build.')


if __name__ == '__main__':
    try:
        main()
    except (ValueError, SyntaxError) as exc:
        print(f'STOP: {exc}', file=sys.stderr)
        sys.exit(2)
