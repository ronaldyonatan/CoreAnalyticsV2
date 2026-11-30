#!/usr/bin/env python3
"""One-time secure creation of CoreAnalyticsV2 Native local env (0600).

Run with: voice-auth-backend/.venv-local-full/bin/python scripts/setup_c1_studio_local_env.py
"""
from __future__ import annotations

import getpass
import json
import os
from pathlib import Path
import stat
import sys

from c1_studio_env import local_env_path


def main():
    path = local_env_path()
    if not path.is_absolute():
        print('BLOCKED LOCAL_PRIVATE_ENV_PATH_MUST_BE_ABSOLUTE', file=sys.stderr)
        return 2
    directory = path.parent
    if directory.is_symlink():
        print('BLOCKED LOCAL_PRIVATE_ENV_DIRECTORY_SYMLINK', file=sys.stderr)
        return 2
    directory.mkdir(mode=0o700, parents=True, exist_ok=True)
    dstat = directory.stat()
    if not stat.S_ISDIR(dstat.st_mode) or dstat.st_uid != os.getuid() or dstat.st_mode & 0o077:
        print('BLOCKED LOCAL_PRIVATE_ENV_DIRECTORY_PERMISSIONS_REQUIRE_OWNER_0700', file=sys.stderr)
        return 2
    if path.exists() or path.is_symlink():
        print('BLOCKED LOCAL_PRIVATE_ENV_ALREADY_EXISTS; edit existing file securely; never overwrite it')
        return 2
    print('Setup satu kali: kredensial disimpan sebagai plaintext di file privat 0600, di luar repository.')
    print('Jangan upload, commit, atau sertakan file ini di Docker image.')
    admin = getpass.getpass('Password PostgreSQL MAIN (postgres): ')
    app = getpass.getpass('Password PostgreSQL app (coreanalytics_app): ')
    worker = getpass.getpass('Password pipeline worker (Enter jika sudah tersimpan di private key): ')
    if not admin or not app:
        print('BLOCKED LOCAL_PRIVATE_ENV_ADMIN_AND_APP_REQUIRED')
        return 2
    values = {
        'C1_STUDIO_MAIN_ADMIN_PASSWORD': admin,
        'CORE_IDENTITY_PG_PASSWORD': app,
    }
    if worker:
        values['C1_PIPELINE_WORKER_PASSWORD'] = worker
    encoded = ''.join(f'{key}={json.dumps(value, ensure_ascii=True)}\n' for key, value in values.items())
    fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    try:
        with os.fdopen(fd, 'w', encoding='utf-8') as stream:
            stream.write(encoded)
            stream.flush()
            os.fchmod(stream.fileno(), 0o600)
    except Exception:
        try:
            path.unlink()
        except OSError:
            pass
        raise
    print(f'PASS LOCAL_PRIVATE_ENV_CREATED: {path}')
    print('Sekarang --start-local / --verify / --dry-run membaca env otomatis tanpa prompt password.')
    return 0


if __name__ == '__main__':
    sys.exit(main())
