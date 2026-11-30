"""Safely retarget only the C1 test session verifier and read adapter.

Modes: --inspect (read-only), --apply (backups and atomic source replacement).
Does not connect to a database or alter permissions.
"""
from __future__ import annotations

import argparse
import ast
import json
import os
from pathlib import Path
import tempfile

SESSION = Path('app/services/management_pg_group_test_session_verifier.py')
READ = Path('app/services/management_pg_group_read_candidate.py')
ALLOWED = ('coreanalytics_c1_test', 'coreanalytics_c1_migration_test')


def require(condition: bool, code: str):
    if not condition:
        raise RuntimeError(code)


def replace_once(value: str, old: str, new: str, code: str) -> str:
    require(value.count(old) == 1, code)
    return value.replace(old, new, 1)


def patch_session(source: str) -> str:
    # The candidate connection has already checked local-only, target DB, and non-superuser.
    source = replace_once(source,
        "_DATABASE = 'coreanalytics_c1_test'\n", '', 'SESSION_DATABASE_BINDING_CHANGED')
    source = replace_once(source,
        '    with candidate._connection() as conn:\n',
        "    with candidate._connection() as conn:\n"
        "        database = conn.execute('SELECT current_database() AS db').fetchone()['db']\n",
        'SESSION_GUARDED_CONNECTION_CHANGED')
    source = replace_once(source,
        "return {'database': _DATABASE, 'user_id': row['user_id'],",
        "return {'database': database, 'user_id': row['user_id'],",
        'SESSION_RETURN_SHAPE_CHANGED')
    ast.parse(source)
    return source


def patch_read(source: str) -> str:
    source = replace_once(source,
        'Database coreanalytics_c1_test ONLY.',
        'Database from explicit local C1 test allowlist ONLY.',
        'READ_DOCSTRING_CHANGED')
    source = replace_once(source,
        "_DB = 'coreanalytics_c1_test'\n",
        "_ALLOWED_DBS = frozenset(('coreanalytics_c1_test', 'coreanalytics_c1_migration_test'))\n"
        "\n"
        "def _target_database():\n"
        "    target = os.getenv('CORE_C1_GROUP_PG_DATABASE')\n"
        "    if target not in _ALLOWED_DBS:\n"
        "        raise GroupCandidateDisabled('C1_GROUP_WRONG_DATABASE')\n"
        "    return target\n",
        'READ_DATABASE_BINDING_CHANGED')
    source = replace_once(source,
        "    import psycopg\n    from psycopg.rows import dict_row\n",
        "    target_db = _target_database()\n"
        "    import psycopg\n    from psycopg.rows import dict_row\n",
        'READ_CONNECTION_SETUP_CHANGED')
    source = replace_once(source, 'dbname=_DB, user=', 'dbname=target_db, user=',
        'READ_CONNECTION_DBNAME_CHANGED')
    source = replace_once(source, "if row['db'] != _DB or", "if row['db'] != target_db or",
        'READ_CONNECTION_GUARD_CHANGED')
    ast.parse(source)
    return source


def atomic_replace(file: Path, data: str):
    fd, tmp = tempfile.mkstemp(prefix='.c1-patch-', dir=str(file.parent))
    try:
        with os.fdopen(fd, 'w', encoding='utf-8', newline='') as f:
            f.write(data)
        os.chmod(tmp, file.stat().st_mode & 0o777)
        os.replace(tmp, file)
    finally:
        if os.path.exists(tmp):
            os.unlink(tmp)


def run(mode: str):
    files = {SESSION: patch_session, READ: patch_read}
    originals = {}
    updated = {}
    for file, transform in files.items():
        require(file.is_file() and not file.is_symlink(), f'MISSING_OR_SYMLINK:{file}')
        source = file.read_text(encoding='utf-8')
        originals[file] = source
        updated[file] = transform(source)
    # Verify prior two-module patch is present; otherwise the four-way DB binding is incomplete.
    candidate = Path('app/services/management_pg_group_candidate.py')
    routes = Path('app/routes/management_api.py')
    require(candidate.is_file() and routes.is_file(), 'PREVIOUS_PATCH_FILES_MISSING')
    cs = candidate.read_text(encoding='utf-8')
    rs = routes.read_text(encoding='utf-8')
    require('dbname=os.environ["CORE_C1_GROUP_PG_DATABASE"]' in cs and
            '"coreanalytics_c1_migration_test"' in cs and
            'row["db"] != os.environ["CORE_C1_GROUP_PG_DATABASE"]' in cs,
            'CANDIDATE_RETARGET_NOT_PRESENT')
    require("identity.get('database') != os.environ['CORE_C1_GROUP_PG_DATABASE']" in rs,
            'HTTP_SESSION_GUARD_RETARGET_NOT_PRESENT')
    if mode == 'apply':
        for file in files:
            backup = file.with_name(file.name + '.before_clean_staging_retarget.bak')
            require(not backup.exists(), f'BACKUP_ALREADY_EXISTS:{backup}')
        # Write backups before editing any file. Fail closed if any cannot be created.
        for file in files:
            backup = file.with_name(file.name + '.before_clean_staging_retarget.bak')
            with backup.open('x', encoding='utf-8') as f:
                f.write(originals[file])
            os.chmod(backup, 0o600)
        for file in files:
            atomic_replace(file, updated[file])
    print(json.dumps({
        'status': 'PASS_DEPENDENCY_RETARGET_PREFLIGHT' if mode == 'inspect'
                  else 'PASS_TWO_DEPENDENCY_FILES_PATCHED',
        'files': [str(p) for p in files],
        'syntax': 'PASS',
        'database_writes': False,
        'source_files_modified': mode == 'apply',
        'runtime_ready': False,
        'next_gate': 'Dedicated test identity, least-privilege role and isolated rollback tests',
    }, indent=2))


def main():
    parser = argparse.ArgumentParser()
    group = parser.add_mutually_exclusive_group(required=True)
    group.add_argument('--inspect', action='store_true')
    group.add_argument('--apply', action='store_true')
    args = parser.parse_args()
    try:
        run('apply' if args.apply else 'inspect')
    except Exception as ex:
        print(json.dumps({'status': 'FAILED_CLOSED', 'reason': str(ex),
                          'database_writes': False}, indent=2))
        raise SystemExit(1)


if __name__ == '__main__':
    main()
