#!/usr/bin/env python3
"""C1 Data Studio native metadata foundation. Additive MAIN-only, no BEAM cutover.

Designed for ~/CoreAnalyticsV2 using existing .venv-local-full and PostgreSQL Docker.
No application process or application Docker containers are modified.
"""
from __future__ import annotations

import argparse
import datetime as dt
import getpass
import hashlib
import json
import os
import shutil
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
SQL = ROOT / 'voice-auth-backend' / 'migrations' / '036_c1_studio_native_foundation.sql'
OUT = Path.home() / 'CoreAnalyticsV2-private-backups' / 'c1-studio-native-foundation'
DB = 'coreanalytics'
PORT = 5433
HOST = '127.0.0.1'
SCHEMA = 'ca_studio'
TABLES = {
    'migration_control', 'object_catalog', 'object_owner', 'object_share',
    'object_admin_group', 'connection_metadata', 'connection_vault',
    'object_document', 'job_run', 'scheduler_state', 'row_access_policy',
    'import_checkpoint', 'change_audit',
}


def stop(code: str, detail: str = '') -> None:
    print(f'STOP_C1_STUDIO_NATIVE_FOUNDATION: {code} {detail}'.strip(), flush=True)
    raise SystemExit(2)


def inventory(conn):
    with conn.cursor() as cur:
        cur.execute('SELECT current_database(), current_user')
        db, user = cur.fetchone()
        if db != DB or user != 'postgres':
            stop('INVALID_TARGET_OR_ADMIN', f'database={db} role={user}')
        cur.execute("SELECT to_regclass('ca_identity.user_account') IS NOT NULL, to_regclass('ca_identity.user_group') IS NOT NULL")
        identity_user, identity_group = cur.fetchone()
        if not (identity_user and identity_group):
            stop('MAIN_IDENTITY_TABLES_MISSING')
        cur.execute("SELECT count(*) FROM pg_catalog.pg_namespace WHERE nspname = 'ca_studio'")
        existing = bool(cur.fetchone()[0])
        cur.execute("SELECT rolcanlogin, rolsuper, rolbypassrls FROM pg_catalog.pg_roles WHERE rolname = 'coreanalytics_app'")
        role = cur.fetchone()
        if role is None or not role[0] or role[1] or role[2]:
            stop('UNSAFE_OR_MISSING_APP_ROLE')
        cur.execute('SELECT count(*) FROM ca_identity.user_account')
        users = cur.fetchone()[0]
        cur.execute('SELECT count(*) FROM ca_identity.user_group')
        groups = cur.fetchone()[0]
        cur.execute("SELECT count(*) FROM pg_catalog.pg_tables WHERE schemaname = 'ca_studio'")
        existing_tables = cur.fetchone()[0]
        return {'target_db': db, 'admin_role': user, 'schema_exists': existing,
                'existing_tables': existing_tables, 'identity_users': users,
                'identity_groups': groups}


def backup_main(stamp: str, password: str) -> Path:
    """pg_dump only; backup material never goes into reports or application directories."""
    OUT.mkdir(parents=True, exist_ok=True, mode=0o700)
    os.chmod(OUT, 0o700)
    dest = OUT / f'coreanalytics_before_studio_foundation_{stamp}.dump'
    fd = os.open(dest, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    os.close(fd)
    # Only the PostgreSQL container is used. Prefer server-matching pg_dump.
    docker_cmd = ['docker', 'exec', '-u', 'postgres', 'postgres-db',
                  'pg_dump', '-U', 'postgres', '-d', DB, '-Fc', '--no-owner']
    mac_dump = shutil.which('pg_dump')
    commands = [(docker_cmd, os.environ.copy())]
    if mac_dump:
        commands.append(([mac_dump, '-h', HOST, '-p', str(PORT), '-U', 'postgres',
                          '-d', DB, '-Fc', '--no-owner'],
                         {**os.environ, 'PGPASSWORD': password}))
    good = False
    for cmd, env in commands:
        try:
            with dest.open('wb') as stream:
                result = subprocess.run(cmd, stdout=stream, stderr=subprocess.PIPE,
                                        timeout=300, env=env, check=False)
            if result.returncode == 0 and dest.stat().st_size >= 1024:
                good = True
                break
        except (OSError, subprocess.TimeoutExpired):
            pass
    if not good:
        dest.unlink(missing_ok=True)
        stop('BACKUP_FAILED', 'Verify PostgreSQL container and pg_dump; no database writes')
    print(f'PASS_C1_STUDIO_MAIN_BACKUP: {dest} (private, do not upload)', flush=True)
    return dest


def main() -> int:
    parser = argparse.ArgumentParser(description='MAIN PostgreSQL ca_studio foundation; no live Data Studio cutover')
    parser.add_argument('--apply', action='store_true', help='backup and install additive schema after typed approval')
    args = parser.parse_args()
    if not SQL.is_file():
        stop('MIGRATION_SQL_NOT_FOUND', str(SQL))
    stamp = dt.datetime.now(dt.timezone.utc).strftime('%Y%m%dT%H%M%SZ')
    OUT.mkdir(parents=True, exist_ok=True, mode=0o700)
    os.chmod(OUT, 0o700)
    try:
        import psycopg
    except ImportError:
        stop('PSYCOPG_MISSING', 'Use voice-auth-backend/.venv-local-full/bin/python')
    pwd = getpass.getpass('Password PostgreSQL postgres (localhost:5433, MAIN): ')
    if not pwd:
        stop('ADMIN_PASSWORD_EMPTY')
    try:
        conn = psycopg.connect(host=HOST, port=PORT, dbname=DB, user='postgres',
                               password=pwd, connect_timeout=8, autocommit=True,
                               options='-c statement_timeout=20000')
    except Exception:
        stop('POSTGRES_MAIN_CONNECTION_FAILED', 'Check postgres-db container, port 5433, and password')
    with conn:
        inv = inventory(conn)
        report = {'generated_utc': stamp, 'action': 'C1_STUDIO_NATIVE_FOUNDATION',
                  'operation': 'apply' if args.apply else 'preflight_only',
                  'source': 'existing app source snapshot and additive schema',
                  'before': inv, 'sql_sha256': hashlib.sha256(SQL.read_bytes()).hexdigest(),
                  'provider_switched': False, 'beam_data_imported': False,
                  'parquet_or_dispatcher_started': False}
        report_path = OUT / f'foundation_{stamp}.json'
        print('DATABASE:', DB, 'IDENTITY USERS:', inv['identity_users'],
              'GROUPS:', inv['identity_groups'], 'SCHEMA EXISTS:', inv['schema_exists'])
        if inv['schema_exists']:
            report['result'] = 'BLOCKED_EXISTING_CA_STUDIO_SCHEMA'
            report_path.write_text(json.dumps(report, indent=2) + '\n')
            os.chmod(report_path, 0o600)
            stop('EXISTING_CA_STUDIO_SCHEMA_REFUSED',
                 'Cannot overwrite E6/test/native schema. Upload only redacted report.')
        if not args.apply:
            report['result'] = 'PASS_PREFLIGHT_NO_WRITES'
            report_path.write_text(json.dumps(report, indent=2) + '\n')
            os.chmod(report_path, 0o600)
            print('PASS_C1_STUDIO_MAIN_FOUNDATION_PREFLIGHT (no writes)')
            print('Run the same command with --apply to create schema after explicit approval')
            print('REPORT:', report_path)
            return 0
        print('Planned change: CREATE ca_studio with 13 empty metadata tables;')
        print('no BEAM import, no provider switch, no app metadata table privileges.')
        confirm = input('Type exactly PREPARE CA_STUDIO MAIN to back up and create schema: ').strip()
        if confirm != 'PREPARE CA_STUDIO MAIN':
            print('CANCELLED. NO DATABASE CHANGES.')
            return 1
        backup = backup_main(stamp, pwd)
        sha = hashlib.sha256()
        with backup.open('rb') as dump_file:
            for chunk in iter(lambda: dump_file.read(1024 * 1024), b''):
                sha.update(chunk)
        report['backup_sha256'] = sha.hexdigest()
        # Atomic migration; on any verification failure the DDL rolls back.
        try:
            with conn.transaction():
                if inventory(conn)['schema_exists']:
                    raise RuntimeError('SCHEMA_APPEARED_CONCURRENTLY')
                conn.execute(SQL.read_text(encoding='utf-8'))
                with conn.cursor() as cur:
                    cur.execute("SELECT tablename FROM pg_catalog.pg_tables WHERE schemaname='ca_studio'")
                    found = {r[0] for r in cur.fetchall()}
                    if found != TABLES:
                        raise RuntimeError(f'TABLE_SET_MISMATCH: expected {len(TABLES)}, got {len(found)}')
                    cur.execute("SELECT status,version FROM ca_studio.migration_control WHERE component='c1_studio_native'")
                    if cur.fetchone() != ('PREPARED', 1):
                        raise RuntimeError('PREPARED_MARKER_INVALID')
                    cur.execute("SELECT has_schema_privilege('coreanalytics_app','ca_studio','USAGE'),"
                                " has_table_privilege('coreanalytics_app','ca_studio.object_catalog','SELECT'),"
                                " has_table_privilege('coreanalytics_app','ca_studio.connection_vault','SELECT'),"
                                " has_table_privilege('coreanalytics_app','ca_studio.object_catalog','INSERT')")
                    usage, read_catalog, read_vault, write_catalog = cur.fetchone()
                    if not usage or read_catalog or read_vault or write_catalog:
                        raise RuntimeError('APP_ROLE_NOT_FAIL_CLOSED')
                    cur.execute('SELECT count(*) FROM ca_identity.user_account')
                    after_users = cur.fetchone()[0]
                    if after_users != inv['identity_users']:
                        raise RuntimeError('IDENTITY_USER_COUNT_CHANGED_DURING_PREPARE')
        except Exception as exc:
            report['result'] = 'ROLLBACK_OR_BLOCKED'
            report['reason'] = type(exc).__name__ + ': ' + str(exc)[:160]
            report_path.write_text(json.dumps(report, indent=2) + '\n')
            os.chmod(report_path, 0o600)
            stop('ATOMIC_SCHEMA_APPLY_FAILED', report['reason'])
        report['result'] = 'PASS_PREPARED_ONLY'
        report['created_tables'] = sorted(TABLES)
        report_path.write_text(json.dumps(report, indent=2) + '\n')
        os.chmod(report_path, 0o600)
        print('PASS_C1_STUDIO_NATIVE_FOUNDATION_PREPARED')
        print('PASS_C1_STUDIO_APP_ROLE_FAIL_CLOSED')
        print('REPORT:', report_path)
        print('BEAM gateway still active; Data Studio WRITE fence unchanged.')
        print('Next: reconcile/import BEAM metadata with IDs, permissions, and versions before any live provider cutover.')
        return 0


if __name__ == '__main__':
    try:
        raise SystemExit(main())
    except KeyboardInterrupt:
        print('\nCANCELLED by user. No new action will be started.')
        raise SystemExit(130)
