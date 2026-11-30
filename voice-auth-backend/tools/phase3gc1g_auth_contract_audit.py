#!/usr/bin/env python3
"""Read-only C1-G authorization/CSRF source audit. Does not import app code or access DB."""
from __future__ import annotations
import ast
from pathlib import Path
import re

ROOT = Path(__file__).resolve().parents[1]
PROJECT = ROOT.parent
ROUTE = ROOT / 'app/routes/management_api.py'
REQUIRED = ('update_user_profile','set_user_status','unlock_user')

def lines_match(path: Path, patterns: tuple[str,...], max_lines: int = 30):
    if not path.exists():
        return []
    matches = []
    for i, line in enumerate(path.read_text(errors='replace').splitlines(),1):
        if any(re.search(p,line,re.I) for p in patterns):
            # only report line numbers and masked static classification, never full lines (secrets)
            matches.append(i)
    return matches[:max_lines]

def get_function(tree, name):
    return next((node for node in ast.walk(tree) if isinstance(node,(ast.FunctionDef,ast.AsyncFunctionDef)) and node.name==name),None)

def main():
    print('PHASE 3G-C1-G — READ-ONLY AUTHORIZATION / CSRF SOURCE AUDIT')
    print('No DB connection, HTTP requests, source changes, or environment secrets.')
    if not ROUTE.is_file():
        print('BLOCKER: missing app/routes/management_api.py')
        return 2
    text=ROUTE.read_text(errors='replace')
    tree=ast.parse(text,filename=str(ROUTE))
    guard=get_function(tree,'_guard_pg_management')
    c1=get_function(tree,'_c1_http_guard')
    print('ROUTE: app/routes/management_api.py')
    print('BEFORE_REQUEST_GUARD:', 'FOUND' if guard else 'MISSING')
    print('LOCAL_CSRF_GUARD:', 'FOUND' if c1 else 'MISSING')
    for fn in REQUIRED:
        print(f'C1_ENDPOINT_{fn.upper()}:', 'FOUND' if get_function(tree,fn) else 'MISSING')
    print('WRITE_GATE_REFERENCES:',len(re.findall(r'CORE_IDENTITY_PG_MANAGEMENT_C1_WRITE|c1_write_enabled',text)))
    print('CSRF_HEADER_REFERENCES:',len(re.findall(r'X-CA-C1-CSRF',text)))
    print('VIEW_MENU_CHECK_REFERENCES:',len(re.findall(r'USER_MANAGEMENT',text)))
    print('WRITE_PERMISSION_HINTS:',len(re.findall(r'can_(?:write|edit|manage|update)|permission_(?:write|edit)|USER_MANAGEMENT_WRITE',text,re.I)))
    print('ROUTE_LINES_PG_GUARD:',lines_match(ROUTE,(r'def _guard_pg_management',r'def _c1_http_guard',r'USER_MANAGEMENT',r'allowed = any',r'X-CA-C1-CSRF')))
    frontend=PROJECT/'voice-dashboard'/'src'
    files=[]
    if frontend.exists():
        for p in frontend.rglob('*'):
            if p.is_file() and p.suffix in {'.tsx','.ts','.jsx','.js'} and ('node_modules' not in p.parts) and ('dist' not in p.parts):
                try:
                    if any(x in p.read_text(errors='replace') for x in ('/api/management/users','X-CA-C1-CSRF','USER_MANAGEMENT','can_write','can_edit')):
                        files.append(p)
                except OSError:
                    pass
    print('FRONTEND_RELEVANT_FILES:')
    for p in files[:30]:
        print(' ',p.relative_to(PROJECT),'lines:',lines_match(p,(r'/api/management/users',r'X-CA-C1-CSRF',r'USER_MANAGEMENT',r'can_write',r'can_edit')))
    if not files: print('  NOT_FOUND (inspect frontend location manually)')
    print('SUMMARY: source inventory only; BEAM permission parity NOT yet established')
    if guard and c1 and all(get_function(tree,n) for n in REQUIRED):
        print('RESULT: AUDIT INVENTORY COMPLETE — WRITE GATE MUST REMAIN DISABLED')
        return 0
    print('RESULT: BLOCKER — MANUAL REVIEW REQUIRED')
    return 1

if __name__=='__main__':
    raise SystemExit(main())
