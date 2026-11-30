#!/usr/bin/env python3
"""Guarded LOCAL C1 Identity promotion into existing PostgreSQL coreanalytics.

Runs on the Mac with .venv-local-full. Docker is used only to call pg_dump/pg_restore
inside the already-existing postgres-db container. No Docker app containers touched.

--inspect : read-only inventory and report.
--apply   : preflight, full target backup, explicit confirmation, atomic *create-only*
            ca_identity restore if the entire namespace is absent, verify, and
            create a separate local main-DB runner. Refuses existing ca_identity.

Never deploys to production or enables Data Studio writes. No credentials written.
"""
from __future__ import annotations

import argparse
import getpass
import hashlib
import json
import os
from pathlib import Path
import re
import secrets
import shutil
import socket
import subprocess
import sys
from datetime import datetime, timezone

ROOT = Path(__file__).resolve().parents[1]
BACKEND = ROOT / 'voice-auth-backend'
STAGE_DB = 'coreanalytics_c1_migration_test'
MAIN_DB = 'coreanalytics'
CONTAINER = 'postgres-db'
PG_HOST = '127.0.0.1'
PG_PORT = 5433
EXPECTED = {
    'user_account': 9,
    'user_group': 4,
    'menu': 11,
    'user_group_member': 4,
    'group_menu_access': 19,
}
APP_USER = 'coreanalytics_app'
IDENT = re.compile(r'^[a-z][a-z0-9_]*$')
UTC = datetime.now(timezone.utc).strftime('%Y%m%dT%H%M%SZ')
BACKUP_ROOT = Path.home() / 'CoreAnalyticsV2-private-backups' / 'c1-coreanalytics-promotion'
RUNNER = ROOT / 'scripts' / 'c1_local_full_one_pass.py'
NEW_RUNNER = ROOT / 'scripts' / 'c1_local_full_coreanalytics.py'


def stop(message: str):
    raise RuntimeError(message)


def check(cond: bool, message: str):
    if not cond:
        stop(message)


def show(message: str):
    print(message, flush=True)


def safe_report(data: dict) -> Path:
    BACKUP_ROOT.mkdir(parents=True, exist_ok=True)
    os.chmod(BACKUP_ROOT, 0o700)
    report = BACKUP_ROOT / f'preflight_{UTC}_{secrets.token_hex(4)}.json'
    with report.open('x', encoding='utf-8') as handle:
        json.dump(data, handle, indent=2, ensure_ascii=False, default=str)
        handle.write('\n')
    os.chmod(report, 0o600)
    show(f'REPORT: {report}')
    return report


def dbconnect(psycopg, database, password, *, row_factory):
    return psycopg.connect(
        host=PG_HOST, port=PG_PORT, dbname=database, user='postgres',
        password=password, row_factory=row_factory, connect_timeout=8,
        options='-c default_transaction_read_only=on -c statement_timeout=30000',
    )


def scalar(conn, sql, args=None):
    # psycopg treats % in SQL text as placeholder syntax when a params
    # sequence is supplied, even if that sequence is empty. Avoid passing
    # params at all for literal, parameter-free SQL.
    if args is None:
        return conn.execute(sql).fetchone()[0]
    return conn.execute(sql, args).fetchone()[0]


def list_tables(conn):
    return [r[0] for r in conn.execute(
        "SELECT tablename FROM pg_catalog.pg_tables WHERE schemaname='ca_identity' ORDER BY tablename"
    ).fetchall()]


def inventory(conn):
    check(scalar(conn, 'SELECT current_database()') in (STAGE_DB, MAIN_DB), 'unexpected database')
    tables = list_tables(conn)
    result = {
        'database': scalar(conn, 'SELECT current_database()'),
        'identity_schema_exists': bool(scalar(conn, "SELECT EXISTS(SELECT 1 FROM pg_namespace WHERE nspname='ca_identity')")),
        'identity_table_count': len(tables),
        'identity_tables': tables,
        'studio_schema_exists': bool(scalar(conn, "SELECT EXISTS(SELECT 1 FROM pg_namespace WHERE nspname='studio')")),
        'other_schemas': [r[0] for r in conn.execute(
            "SELECT nspname FROM pg_namespace WHERE nspname NOT LIKE 'pg_%' AND nspname NOT IN ('information_schema','ca_identity') ORDER BY 1"
        ).fetchall()],
    }
    counts = {}
    for table in tables:
        check(IDENT.fullmatch(table) is not None, f'unexpected table name: {table}')
        counts[table] = scalar(conn, f'SELECT count(*) FROM ca_identity."{table}"')
    result['identity_row_counts'] = counts
    if result['database'] == MAIN_DB:
        result['other_connections'] = [
            {'user': r[0], 'application': r[1], 'state': r[2]}
            for r in conn.execute('''
              SELECT usename, left(coalesce(application_name,''),80), coalesce(state,'')
                FROM pg_stat_activity
               WHERE datname=current_database() AND pid<>pg_backend_pid()
               ORDER BY usename,application_name
            ''').fetchall()
        ]
    return result


def stage_checks(conn, inv):
    check(inv['identity_schema_exists'], 'staging ca_identity schema missing')
    check(len(inv['identity_tables']) == 14, f'expected 14 C1 staging tables, got {len(inv["identity_tables"])}')
    # The initial BEAM import is a *minimum baseline*, not a permanent row count.
    # In particular, testing Group Management may legitimately add grants.
    # The complete current snapshot is hashed before/after backup and compared
    # with the target after restore, so additional valid records are preserved.
    for table, minimum in EXPECTED.items():
        actual = inv['identity_row_counts'].get(table)
        check(actual is not None and actual >= minimum,
              f'staging {table} below baseline: minimum {minimum}, got {actual}')

    check(scalar(conn, """SELECT count(*) FROM ca_identity.group_menu_access a
        LEFT JOIN ca_identity.user_group g ON g.group_id=a.group_id
        LEFT JOIN ca_identity.menu m ON m.menu_id=a.menu_id
        WHERE g.group_id IS NULL OR m.menu_id IS NULL""") == 0,
        'staging group_menu_access has orphan group/menu references')
    check(scalar(conn, """SELECT count(*) FROM (
        SELECT a.group_id, a.menu_id FROM ca_identity.group_menu_access a
        GROUP BY a.group_id, a.menu_id HAVING count(*) > 1
    ) duplicates""") == 0,
        'staging group_menu_access has duplicate group/menu grants')
    check(scalar(conn, """SELECT count(*) FROM ca_identity.user_group_member gm
        LEFT JOIN ca_identity.user_account u ON u.user_id=gm.user_id
        LEFT JOIN ca_identity.user_group g ON g.group_id=gm.group_id
        WHERE u.user_id IS NULL OR g.group_id IS NULL""") == 0,
        'staging user_group_member has orphan user/group references')
    check(scalar(conn, """SELECT count(*) FROM (
        SELECT gm.user_id, gm.group_id FROM ca_identity.user_group_member gm
        GROUP BY gm.user_id, gm.group_id HAVING count(*) > 1
    ) duplicates""") == 0,
        'staging user_group_member has duplicate assignments')
    check(scalar(conn, '''SELECT count(*) FROM ca_identity.user_account u
        JOIN ca_identity.user_group_member gm ON gm.user_id=u.user_id
        JOIN ca_identity.user_group g ON g.group_id=gm.group_id
        WHERE lower(u.username)='ronald' AND u.is_active AND NOT u.is_locked
        AND left(u.password_hash, 10) = '$argon2id$' AND g.group_code='ADMIN' AND g.is_active''') == 1,
        'staging ronald ADMIN native login not verified')
    check(scalar(conn, "SELECT count(*) FROM ca_identity.user_account WHERE is_active AND lower(username)<>'ronald'") == 0,
          'other active staging user: unsafe to promote')


def ephemeral_tables(names):
    return [name for name in names if name in {
        'user_session', 'login_event', 'password_reset_token',
        'password_reset_request', 'password_reset', 'reset_token',
    }]


def table_digest(conn, name):
    check(IDENT.fullmatch(name) is not None, 'invalid identifier')
    rows = [r[0] for r in conn.execute(f'SELECT row_to_json(x)::text FROM ca_identity."{name}" x')]
    h = hashlib.sha256()
    for row in sorted(rows):
        h.update(row.encode('utf-8'))
        h.update(b'\n')
    return h.hexdigest()


def docker_dump(password, database, archive, *, schema_only=False, excludes=()):
    check(database in (STAGE_DB, MAIN_DB), 'invalid database selection')
    check(shutil.which('docker') is not None, 'Docker CLI unavailable')
    sql = ('IFS= read -r PGPASSWORD; export PGPASSWORD; '
           'exec pg_dump -h 127.0.0.1 -p 5432 -U postgres '
           f'-d {database} --format=custom')
    if schema_only:
        sql += ' --schema=ca_identity --no-owner'
        for name in excludes:
            check(IDENT.fullmatch(name) is not None, 'bad exclude table name')
            sql += f' --exclude-table-data=ca_identity.{name}'
    elif database != MAIN_DB:
        stop('full backup permitted only for coreanalytics target')
    with archive.open('xb') as out:
        os.fchmod(out.fileno(), 0o600)
        p = subprocess.run(['docker', 'exec', '-i', CONTAINER, 'sh', '-c', sql],
                           input=(password+'\n').encode('utf-8'), stdout=out,
                           stderr=subprocess.PIPE, timeout=1800)
    check(p.returncode == 0 and archive.stat().st_size > 128,
          f'pg_dump failed for {database}: {p.stderr.decode(errors="replace")[-650:]}')


def docker_restore(password, archive):
    # pg_restore --single-transaction: any SQL error rolls back all schema creation.
    sql = ('IFS= read -r PGPASSWORD; export PGPASSWORD; '
           'exec pg_restore -h 127.0.0.1 -p 5432 -U postgres '
           f'-d {MAIN_DB} --single-transaction --exit-on-error --no-owner')
    proc = subprocess.Popen(['docker', 'exec', '-i', CONTAINER, 'sh', '-c', sql],
                            stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
    try:
        check(proc.stdin is not None, 'missing stdin')
        proc.stdin.write((password+'\n').encode('utf-8'))
        with archive.open('rb') as src:
            while True:
                chunk = src.read(1024*256)
                if not chunk:
                    break
                proc.stdin.write(chunk)
        proc.stdin.close()
        check(proc.stdout is not None and proc.stderr is not None, 'missing pipe')
        stdout = proc.stdout.read()
        stderr = proc.stderr.read()
        code = proc.wait(timeout=300)
        check(code == 0, 'pg_restore failed; transaction rolled back. '
              + stderr.decode(errors='replace')[-700:])
    finally:
        if proc.poll() is None:
            proc.kill()
            proc.wait()


def app_role_checks(psycopg, password):
    # This does NOT make any grants; it verifies copied privileges only.
    with dbconnect(psycopg, MAIN_DB, password, row_factory=None) as conn:
        checks = {
            'schema_usage': scalar(conn, "SELECT has_schema_privilege(%s,'ca_identity','USAGE')", (APP_USER,)),
            'user_select': scalar(conn, "SELECT has_table_privilege(%s,'ca_identity.user_account','SELECT')", (APP_USER,)),
            'voice_profile_select': scalar(conn, "SELECT has_table_privilege(%s,'ca_identity.voice_profile','SELECT')", (APP_USER,)),
            'group_select': scalar(conn, "SELECT has_table_privilege(%s,'ca_identity.user_group','SELECT')", (APP_USER,)),
            'session_insert': scalar(conn, "SELECT has_table_privilege(%s,'ca_identity.user_session','INSERT')", (APP_USER,)),
            'login_log_insert': scalar(conn, "SELECT has_table_privilege(%s,'ca_identity.login_event','INSERT')", (APP_USER,)),
            'failed_count_update': scalar(conn, "SELECT has_column_privilege(%s,'ca_identity.user_account','failed_login_count','UPDATE')", (APP_USER,)),
        }
        return checks


def generate_main_runner(*, dry_run=False):
    check(RUNNER.is_file(), f'local runner missing: {RUNNER}')
    original = RUNNER.read_text(encoding='utf-8')
    check(original.count("DB = 'coreanalytics_c1_migration_test'") == 1,
          'unexpected local runner DB selector; do not replace other code')
    check(original.count('coreanalytics_c1_migration_test') >= 5,
          'not the reviewed staging launcher; refuse automatic rewrite')
    check(original.count("'run_c1_local_full_runtime.py'") == 1,
          'runtime path not in expected form')
    check(original.count('tests.run_c1_local_full_runtime') == 1,
          'backend module path not in expected form')
    data = original.replace('coreanalytics_c1_migration_test', MAIN_DB)
    data = data.replace('run_c1_local_full_runtime.py', 'run_c1_local_main_runtime.py')
    data = data.replace('tests.run_c1_local_full_runtime', 'tests.run_c1_local_main_runtime')
    data = data.replace("'staging_database': DB", "'identity_database': DB")
    data = data.replace('PASS_C1_PG_STAGING_PREFLIGHT', 'PASS_C1_PG_MAIN_PREFLIGHT')
    import ast
    ast.parse(data, filename=str(NEW_RUNNER))
    if NEW_RUNNER.exists():
        check(NEW_RUNNER.read_text(encoding='utf-8') == data,
              f'existing {NEW_RUNNER.name} differs; refuse overwrite')
        return False
    if dry_run:
        return True
    with NEW_RUNNER.open('x', encoding='utf-8') as f:
        f.write(data)
    return True


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    group = parser.add_mutually_exclusive_group(required=True)
    group.add_argument('--inspect', action='store_true', help='READ-ONLY preflight; report only')
    group.add_argument('--apply', action='store_true', help='guarded CREATE-ONLY Identity promotion')
    parser.add_argument('--start-local', action='store_true', help='After promotion, launch local full stack automatically')
    args = parser.parse_args()
    check(not args.start_local or args.apply, '--start-local requires --apply')
    check(sys.platform == 'darwin', 'Mac-only package; do not run on Docker/production host')
    check(ROOT.name == 'CoreAnalyticsV2' and BACKEND.is_dir(), 'unexpected workspace')
    check((BACKEND / '.venv-local-full' / 'bin' / 'python').exists(), 'local venv missing')
    try:
        import psycopg
    except ImportError:
        stop('Run with voice-auth-backend/.venv-local-full/bin/python')

    password = getpass.getpass('PostgreSQL postgres password (local port 5433): ')
    check(password and '\n' not in password, 'invalid empty/multiline PostgreSQL password')
    from psycopg.rows import tuple_row

    with dbconnect(psycopg, STAGE_DB, password, row_factory=tuple_row) as stage:
        stage_inv = inventory(stage)
        stage_checks(stage, stage_inv)
        ephemeral = ephemeral_tables(stage_inv['identity_tables'])
        stage_hashes = {name: table_digest(stage, name)
                        for name in stage_inv['identity_tables'] if name not in ephemeral}
    with dbconnect(psycopg, MAIN_DB, password, row_factory=tuple_row) as main_db:
        main_inv = inventory(main_db)
    status = {
        'timestamp_utc': datetime.now(timezone.utc).isoformat(),
        'status': 'PREFLIGHT',
        'host': PG_HOST,
        'port': PG_PORT,
        'source': stage_inv,
        'destination': main_inv,
        'excluded_ephemeral_data_tables': ephemeral,
        'stage_non_ephemeral_hashes': stage_hashes,
        'rule': 'CREATE_ONLY: destination ca_identity must not exist; no overwrite, no merge',
        'data_studio_writes': 'STILL_BLOCKED',
    }
    report_path = safe_report(status)
    show('DATABASE INVENTORY (READ ONLY):')
    show(json.dumps({
        'source_db': STAGE_DB,
        'source_counts': {k: stage_inv['identity_row_counts'].get(k) for k in EXPECTED},
        'target_db': MAIN_DB,
        'target_has_ca_identity': main_inv['identity_schema_exists'],
        'target_identity_counts': main_inv['identity_row_counts'],
        'target_has_studio': main_inv['studio_schema_exists'],
        'target_other_connections': main_inv.get('other_connections', []),
    }, indent=2))
    if args.inspect:
        show('PASS_C1_MAIN_READ_ONLY_PREFLIGHT: no database changes')
        return 0

    check(shutil.which('docker') is not None, 'Docker CLI unavailable')
    check(not main_inv['identity_schema_exists'],
          'BLOCKED: coreanalytics already has ca_identity. No automatic overwrite/merge. Upload only the preflight JSON report for a conflict-safe plan.')
    check(not main_inv['other_connections'],
          'BLOCKED: coreanalytics has other client connections. This might be an in-use database; stop only the clients you own, review report first.')
    check(scalar_with_new_connection(psycopg, password,
                                    "SELECT EXISTS(SELECT 1 FROM pg_roles WHERE rolname='coreanalytics_app')"),
          'coreanalytics_app role missing')
    check(not port_busy(5011) and not port_busy(5173),
          'BLOCKED: stop previous local frontend/backend (ports 5011 and/or 5173) before promotion')
    check(RUNNER.is_file() and "DB = 'coreanalytics_c1_migration_test'" in RUNNER.read_text(),
          'staging runner changed; refuse to generate new launcher')
    generate_main_runner(dry_run=True)  # Test ALL source transformations BEFORE any DB mutation.

    BACKUP_ROOT.mkdir(parents=True, exist_ok=True)
    os.chmod(BACKUP_ROOT, 0o700)
    suffix = f'{UTC}_{secrets.token_hex(4)}'
    full_target_backup = BACKUP_ROOT / f'coreanalytics_before_c1_{suffix}.dump'
    source_archive = BACKUP_ROOT / f'identity_staging_{suffix}.dump'
    show('STEP 1/4: PostgreSQL full BACKUP coreanalytics (no changes)')
    docker_dump(password, MAIN_DB, full_target_backup)
    show(f'PASS_C1_FULL_TARGET_BACKUP: {full_target_backup} ({full_target_backup.stat().st_size} bytes)')
    show('STEP 2/4: schema+non-ephemeral Identity snapshot (no changes)')
    docker_dump(password, STAGE_DB, source_archive, schema_only=True, excludes=ephemeral)
    show(f'PASS_C1_IDENTITY_ARCHIVE: {source_archive}')
    check(source_archive.stat().st_size > 128, 'source archive empty')

    # Check source remains stable since preflight, and target namespace still absent.
    with dbconnect(psycopg, STAGE_DB, password, row_factory=tuple_row) as stage:
        check(list_tables(stage) == stage_inv['identity_tables'], 'stage tables changed since preflight')
        check(all(table_digest(stage, name) == digest for name, digest in stage_hashes.items()),
              'stage identity changed since preflight: cancel promotion')
    with dbconnect(psycopg, MAIN_DB, password, row_factory=tuple_row) as main_db:
        fresh = inventory(main_db)
        check(not fresh['identity_schema_exists'] and not fresh['other_connections'],
              'target schema/client activity changed since backup; cancel promotion')

    show('STEP 3/4: authorization — main database will receive ca_identity and test ronald password hash')
    typed = input('Type exactly "PROMOTE LOCAL C1 TO coreanalytics" to authorize CREATE-ONLY migration: ').strip()
    check(typed == 'PROMOTE LOCAL C1 TO coreanalytics', 'confirmation not received; no database changes')
    docker_restore(password, source_archive)
    show('RESTORE TRANSACTION COMMITTED; begin independent verification')

    with dbconnect(psycopg, MAIN_DB, password, row_factory=tuple_row) as main_db:
        fresh = inventory(main_db)
        check(fresh['identity_tables'] == stage_inv['identity_tables'], 'target identity table set mismatch')
        check(all(fresh['identity_row_counts'][name] == stage_inv['identity_row_counts'][name]
                  for name in stage_inv['identity_tables'] if name not in ephemeral),
              'target identity row counts mismatch')
        check(all(fresh['identity_row_counts'][name] == 0 for name in ephemeral),
              'target ephemeral identity tables must be empty')
        check(all(table_digest(main_db, name) == digest for name, digest in stage_hashes.items()),
              'target non-ephemeral identity data hash mismatch')
        stage_checks(main_db, fresh)
    privileges = app_role_checks(psycopg, password)
    status['status'] = 'PROMOTED_AND_VERIFIED' if all(privileges.values()) else 'PROMOTED_ROLE_PRIVILEGES_INCOMPLETE'
    status['target_privileges'] = privileges
    status['full_backup_path'] = str(full_target_backup)
    status['source_archive_path'] = str(source_archive)
    report_path = safe_report(status)
    check(all(privileges.values()),
          'Identity restored but app-role privileges incomplete; do not start app. Report target privilege state for targeted GRANT.')

    show('STEP 4/4: generate separate runner for local coreanalytics; staging runner untouched')
    created = generate_main_runner()
    show(f'PASS_C1_MAIN_DB_PROMOTED: main launcher {NEW_RUNNER} ({"created" if created else "already present"})')
    show('NOTE: Data Studio WRITE fence stays ACTIVE; no production cutover has been performed.')
    show('NOTE: ronald uses its staging test password hash; rotate before any production usage.')
    if args.start_local:
        show('Starting local application using main DB; use Ctrl+C to stop.')
        vpy = BACKEND / '.venv-local-full' / 'bin' / 'python'
        os.execv(str(vpy), [str(vpy), str(NEW_RUNNER), '--no-install'])
    else:
        show(f'NEXT: {BACKEND / ".venv-local-full/bin/python"} {NEW_RUNNER} --no-install')
    return 0


def scalar_with_new_connection(psycopg, password, sql):
    from psycopg.rows import tuple_row
    with dbconnect(psycopg, MAIN_DB, password, row_factory=tuple_row) as conn:
        return scalar(conn, sql)


def port_busy(port):
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as sock:
        sock.settimeout(0.3)
        return sock.connect_ex(('127.0.0.1', port)) == 0


if __name__ == '__main__':
    os.umask(0o077)
    try:
        raise SystemExit(main())
    except (RuntimeError, subprocess.TimeoutExpired, OSError, KeyboardInterrupt) as exc:
        print('STOP_C1_SAFE_PROMOTION:', str(exc), file=sys.stderr)
        raise SystemExit(2)
