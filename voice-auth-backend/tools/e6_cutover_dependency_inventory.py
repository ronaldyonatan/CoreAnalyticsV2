#!/usr/bin/env python3
"""Read-only CoreAnalyticsV2 BEAM dependency inventory; never reads .env or secrets."""
from __future__ import annotations
import argparse
import ast
import json
import pathlib
import re
from collections import Counter
from datetime import datetime, timezone

SKIP_DIRS = {'.git', '.venv', 'venv', 'node_modules', 'dist', 'build', '__pycache__', '.next', '.pytest_cache', 'coverage', 'archive', 'backups'}
SKIP_NAMES = {'server.py.e6backup', '.env', 'secrets.json'}
PATTERNS = {
    'BEAM_GATEWAY': re.compile(r'\b(?:core_api|CoreApiError|core_api_client|BEAM|beam_api|BEAM_URL)\b', re.I),
    'SQLSERVER_METADATA': re.compile(r'\b(?:pyodbc|pymssql|sqlserver|mssql|STUDIO_SQL_HOST_POLICY)\b', re.I),
    'POSTGRES_NATIVE': re.compile(r'\b(?:psycopg|ca_studio\.|CORE_IDENTITY_PG_|studio_connections_pg_)\b', re.I),
}
MUTATION_HINT = re.compile(r'\b(?:create|update|delete|save|grant|revoke|execute|dispatch|publish|deactivate|register|transfer|schedule|run)\b', re.I)
SECRET_TOKEN = re.compile(r'(?i)(password|secret|token|api.?key|authorization|credential|private.?key)')

def callable_names(source: str) -> list[str]:
    try:
        tree = ast.parse(source)
    except (SyntaxError, ValueError):
        return []
    out = []
    for node in ast.walk(tree):
        if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)):
            out.append(node.name)
    return sorted(set(out))

def scan(root: pathlib.Path) -> dict:
    records = []
    scanned = 0
    for p in sorted(root.rglob('*')):
        if not p.is_file() or p.suffix not in {'.py', '.ts', '.tsx', '.js', '.jsx', '.sql'}:
            continue
        rel = p.relative_to(root)
        if any(part in SKIP_DIRS or part.startswith('.') for part in rel.parts[:-1]):
            continue
        if p.name in SKIP_NAMES or p.name.startswith('.env') or SECRET_TOKEN.search(p.name):
            continue
        if p.stat().st_size > 1_000_000:
            continue
        try:
            src = p.read_text(encoding='utf-8')
        except (OSError, UnicodeDecodeError):
            continue
        scanned += 1
        if p.suffix == '.sql' and ('migration' in rel.parts or 'tools' in rel.parts):
            # SQL migration references are useful but separate from active runtime callers.
            layer = 'migration_or_tool'
        elif any(x in rel.parts for x in ('tools', 'migrations', 'tests', '__tests__')):
            layer = 'migration_or_tool'
        else:
            layer = 'runtime_candidate'
        tags = {}
        for tag, pat in PATTERNS.items():
            matches = [(i, line) for i, line in enumerate(src.splitlines(), 1) if pat.search(line)]
            if matches:
                # No line snippets, literals, SQL or credentials ever leave the scanner.
                tags[tag] = {'line_numbers': [i for i, _ in matches[:60]], 'count': len(matches)}
        if tags:
            records.append({'file': rel.as_posix(), 'layer': layer,
                            'tags': tags,
                            'functions': callable_names(src)[:100] if p.suffix == '.py' else [],
                            'mutation_name_candidates': [n for n in callable_names(src) if MUTATION_HINT.search(n)][:40] if p.suffix == '.py' else []})
    counts = Counter()
    runtime_beam = []
    for r in records:
        for tag in r['tags']:
            counts[tag] += 1
        if r['layer'] == 'runtime_candidate' and 'BEAM_GATEWAY' in r['tags']:
            runtime_beam.append(r['file'])
    return {'format_version': 1, 'generated_utc': datetime.now(timezone.utc).isoformat(),
            'project_root_label': root.name, 'scanned_source_files': scanned,
            'tagged_file_counts': dict(counts),
            'runtime_beam_files': runtime_beam, 'records': records,
            'scope_note': 'Static lexical inventory only. Tags are leads, not verified call graph. No contents or secrets included.'}

def main():
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument('--root', default='..', help='CoreAnalyticsV2 project root (default parent of voice-auth-backend)')
    ap.add_argument('--out', default='e6_cutover_inventory.json')
    args = ap.parse_args()
    root = pathlib.Path(args.root).expanduser().resolve()
    if not root.is_dir() or not (root / 'voice-auth-backend').is_dir():
        ap.error('Root must contain voice-auth-backend; refusing to scan unrelated path')
    dest = pathlib.Path(args.out).expanduser().resolve()
    if dest.is_relative_to(root) and ('node_modules' in dest.parts or '.git' in dest.parts):
        ap.error('Invalid output location')
    result = scan(root)
    dest.parent.mkdir(parents=True, exist_ok=True)
    dest.write_text(json.dumps(result, ensure_ascii=False, indent=2) + '\n', encoding='utf-8')
    print('PASS: read-only inventory created:', dest)
    print('Scanned source files:', result['scanned_source_files'])
    print('Runtime BEAM references:', len(result['runtime_beam_files']))
    print('Tags:', result['tagged_file_counts'])
    print('No source bodies, SQL literals, .env, or credentials were exported.')

if __name__ == '__main__':
    main()
