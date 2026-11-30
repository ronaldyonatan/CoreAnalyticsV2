#!/usr/bin/env python3
"""Safe one-time CoreAnalyticsV2 Management PG READ staging allowlist fix.

The C1 full-local runner uses coreanalytics_c1_migration_test, while an older
Management read adapter hardcoded coreanalytics. Only touch that explicit guard.
No DB connections or writes; fail closed if file content differs.
"""
from __future__ import annotations

import os
from pathlib import Path
import shutil
import sys
import importlib.util
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
TARGET = ROOT / 'voice-auth-backend/app/services/management_pg_read_repository.py'
BACKUP = TARGET.with_name(TARGET.name + '.before_c1_staging_db_allowlist')
OLD = "and os.getenv('CORE_IDENTITY_PG_DATABASE', '') == 'coreanalytics'"
NEW = "and os.getenv('CORE_IDENTITY_PG_DATABASE', '') in ('coreanalytics', 'coreanalytics_c1_migration_test')"


def stop(reason: str) -> None:
    print('STOP_C1_MANAGEMENT_PG_STAGING_PATCH:', reason, file=sys.stderr)
    raise SystemExit(1)


def check_behavior() -> None:
    # No database calls: import and only exercise the pure boolean gate.
    spec = importlib.util.spec_from_file_location('c1_mgmt_read_staging_check', TARGET)
    if spec is None or spec.loader is None:
        stop('Cannot inspect Management read adapter')
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    scenarios = [
        ({'CORE_IDENTITY_PG_DATABASE': 'coreanalytics_c1_migration_test'}, True, 'staging'),
        ({'CORE_IDENTITY_PG_DATABASE': 'coreanalytics'}, True, 'legacy default'),
        ({'CORE_IDENTITY_PG_DATABASE': 'postgres'}, False, 'unknown database'),
        ({'CORE_IDENTITY_PG_DATABASE': 'coreanalytics_c1_migration_test', 'CORE_IDENTITY_PASSWORD_PROVIDER': 'beam'}, False, 'BEAM provider'),
        ({'CORE_IDENTITY_PG_DATABASE': 'coreanalytics_c1_migration_test', 'CORE_IDENTITY_PG_HOST': '192.168.1.2'}, False, 'non-local host'),
        ({'CORE_IDENTITY_PG_DATABASE': 'coreanalytics_c1_migration_test', 'CORE_IDENTITY_PG_USER': 'postgres'}, False, 'wrong role'),
    ]
    base = {
        'CORE_IDENTITY_PG_MANAGEMENT_READ_PROVIDER': 'postgres',
        'CORE_IDENTITY_PASSWORD_PROVIDER': 'postgres',
        'CORE_IDENTITY_PG_HOST': '127.0.0.1',
        'CORE_IDENTITY_PG_DATABASE': 'coreanalytics_c1_migration_test',
        'CORE_IDENTITY_PG_USER': 'coreanalytics_app',
    }
    for override, expected, name in scenarios:
        env = {**base, **override}
        with patch.dict(os.environ, env, clear=True):
            actual = mod.pg_management_reads_enabled()
        if actual is not expected:
            stop(f'Guard scenario {name}: expected {expected}, got {actual}')
    print('PASS_C1_MANAGEMENT_DB_ALLOWLIST_SELFTEST')


def main():
    if not TARGET.is_file():
        stop(f'Missing {TARGET}')
    data = TARGET.read_text(encoding='utf-8')
    if 'def pg_management_reads_enabled' not in data:
        stop('Missing expected management guard; source structure changed')
    if data.count(OLD) == 1 and NEW not in data:
        if BACKUP.exists():
            stop(f'Backup already exists: {BACKUP}; do not overwrite')
        shutil.copy2(TARGET, BACKUP)
        try:
            TARGET.write_text(data.replace(OLD, NEW, 1), encoding='utf-8')
            check_behavior()
        except BaseException:
            shutil.copy2(BACKUP, TARGET)
            raise
        print('PATCH_C1_MANAGEMENT_STAGING_DB_APPLIED')
        print('Backup:', BACKUP)
    elif data.count(NEW) == 1 and OLD not in data:
        check_behavior()
        print('PATCH_C1_MANAGEMENT_STAGING_DB_ALREADY_APPLIED')
    else:
        stop('Database allowlist guard not in expected form. No source modified. Upload the current management_pg_read_repository.py.')
    print('Changes limited to:', TARGET)
    print('No database connections or mutations were performed.')


if __name__ == '__main__':
    main()
