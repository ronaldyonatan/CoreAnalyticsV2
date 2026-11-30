"""Guarded local-only retarget for CoreAnalytics C1 Group Management candidate.

Only edits the two files whose exact source snippets have been reviewed.
Does not change app defaults, PostgreSQL privileges, or databases.
Run --inspect first; --apply modifies files after preflight and keeps backups.
"""
from __future__ import annotations
import argparse
import ast
import json
from pathlib import Path
import re
import shutil
import sys

ROOT = Path(__file__).resolve().parents[1]
ADAPTER = ROOT / 'app/services/management_pg_group_candidate.py'
ROUTES = ROOT / 'app/routes/management_api.py'
OLD_DB = 'coreanalytics_c1_test'
NEW_DB = 'coreanalytics_c1_migration_test'
ALLOWED = (OLD_DB, NEW_DB)


def substitute_once(text: str, old: str, new: str, label: str) -> str:
    occurrences = text.count(old)
    if occurrences != 1:
        raise RuntimeError(f'{label}: expected exactly one occurrence; found {occurrences}')
    return text.replace(old, new, 1)


def proposed() -> tuple[dict[Path, str], dict[Path, str]]:
    originals = {p: p.read_text(encoding='utf-8') for p in (ADAPTER, ROUTES)}
    adapter, routes = originals[ADAPTER], originals[ROUTES]
    # Replace only literal locations seen in provided source, not global search/replace.
    adapter = substitute_once(
        adapter,
        'and os.getenv("CORE_C1_GROUP_PG_DATABASE") == "coreanalytics_c1_test"',
        'and os.getenv("CORE_C1_GROUP_PG_DATABASE") in ("coreanalytics_c1_test", "coreanalytics_c1_migration_test")',
        'adapter candidate opt-in allowlist',
    )
    adapter = substitute_once(
        adapter,
        'dbname="coreanalytics_c1_test",',
        'dbname=os.environ["CORE_C1_GROUP_PG_DATABASE"],',
        'adapter psycopg dbname',
    )
    adapter = substitute_once(
        adapter,
        'if row["db"] != "coreanalytics_c1_test":',
        'if row["db"] != os.environ["CORE_C1_GROUP_PG_DATABASE"]:',
        'adapter verified database',
    )
    routes = substitute_once(
        routes,
        "or identity.get('database') != 'coreanalytics_c1_test'",
        "or identity.get('database') != os.environ['CORE_C1_GROUP_PG_DATABASE']",
        'route verified session database',
    )
    for path, src in ((ADAPTER, adapter), (ROUTES, routes)):
        ast.parse(src, filename=str(path))
    return originals, {ADAPTER: adapter, ROUTES: routes}


def dependency_scan() -> list[dict[str, object]]:
    # These modules share the same connection/session domain and were not provided.
    files = [
        ROOT / 'app/services/management_pg_group_test_session_verifier.py',
        ROOT / 'app/services/management_pg_group_read_candidate.py',
    ]
    results = []
    for path in files:
        if not path.is_file():
            results.append({'file': str(path.relative_to(ROOT)), 'status': 'NOT_FOUND'})
            continue
        content = path.read_text(encoding='utf-8')
        matches = []
        for n, line in enumerate(content.splitlines(), 1):
            if OLD_DB in line or 'CORE_C1_GROUP_PG_DATABASE' in line:
                matches.append({'line': n, 'kind': 'OLD_DB_LITERAL' if OLD_DB in line else 'ENV_CONFIG'})
        results.append({'file': str(path.relative_to(ROOT)), 'status': 'CHECK_REQUIRED' if matches else 'NO_DB_REFERENCE', 'references': matches})
    return results


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    mode = parser.add_mutually_exclusive_group(required=True)
    mode.add_argument('--inspect', action='store_true')
    mode.add_argument('--apply', action='store_true')
    args = parser.parse_args()
    try:
        originals, changes = proposed()
    except Exception as exc:
        print(json.dumps({'status': 'FAILED_CLOSED', 'stage': 'SOURCE_PREFLIGHT', 'error': str(exc)}, indent=2))
        return 2
    scan = dependency_scan()
    if args.inspect:
        print(json.dumps({'status': 'PASS_LOCAL_PATCH_PREFLIGHT', 'files_to_modify': [str(p.relative_to(ROOT)) for p in changes], 'python_syntax': 'PASS', 'dependency_scan': scan, 'database_writes': False}, indent=2))
        return 0
    backups = {}
    try:
        for path, old_content in originals.items():
            if path.read_text(encoding='utf-8') != old_content:
                raise RuntimeError('source_changed_since_preflight')
        for path in changes:
            backup = path.with_suffix(path.suffix + '.before_clean_staging_retarget.bak')
            if backup.exists():
                raise RuntimeError(f'backup_already_exists: {backup.name}')
            shutil.copy2(path, backup)
            backups[path] = backup
        for path, new_source in changes.items():
            path.write_text(new_source, encoding='utf-8')
            ast.parse(path.read_text(encoding='utf-8'), filename=str(path))
        print(json.dumps({'status': 'PASS_TWO_FILE_RETARGET_PATCH_APPLIED', 'files_modified': [str(p.relative_to(ROOT)) for p in changes], 'database_writes': False, 'dependency_scan': scan, 'ready_for_runtime': False, 'next_step': 'Inspect verifier/read-adapter DB binding before test bootstrap'}, indent=2))
        return 0
    except Exception as exc:
        for path, backup in backups.items():
            shutil.copy2(backup, path)
        print(json.dumps({'status': 'FAILED_CLOSED_RESTORED', 'error': str(exc)}, indent=2))
        return 3


if __name__ == '__main__':
    sys.exit(main())
