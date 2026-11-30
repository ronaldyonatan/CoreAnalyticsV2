"""Strict local CLI environment loader for CoreAnalyticsV2 Native Studio.

Docker and production read role-scoped environment files through Compose.
The administrator password must NEVER be injected into runtime containers.
"""
from __future__ import annotations

import os
from pathlib import Path
import stat

from dotenv import dotenv_values


class LocalEnvError(RuntimeError):
    pass


LOCAL_KEYS = (
    'C1_STUDIO_MAIN_ADMIN_PASSWORD',
    'CORE_IDENTITY_PG_PASSWORD',
    'C1_PIPELINE_WORKER_PASSWORD',
)
DEFAULT_LOCAL_ENV = Path.home() / 'CoreAnalyticsV2-private-config' / 'native.local.env'


def local_env_path(environ=None):
    environ = os.environ if environ is None else environ
    chosen = environ.get('CORE_STUDIO_ENV_FILE', '').strip()
    return Path(chosen).expanduser() if chosen else DEFAULT_LOCAL_ENV


def load_private_local_env(environ=None):
    """Load three role-scoped passwords without replacing explicit shell env.

    Returns False only when the optional default env file is absent.
    Any explicitly configured path must exist and be private.
    """
    environ = os.environ if environ is None else environ
    path = local_env_path(environ)
    explicit = bool(environ.get('CORE_STUDIO_ENV_FILE', '').strip())
    if not path.is_absolute():
        raise LocalEnvError('LOCAL_PRIVATE_ENV_PATH_MUST_BE_ABSOLUTE')
    if path.is_symlink():
        raise LocalEnvError('LOCAL_PRIVATE_ENV_SYMLINK_BLOCKED')
    try:
        info = path.stat()
    except FileNotFoundError:
        if explicit:
            raise LocalEnvError('LOCAL_PRIVATE_ENV_FILE_NOT_FOUND') from None
        return False
    except OSError:
        raise LocalEnvError('LOCAL_PRIVATE_ENV_FILE_NOT_READABLE') from None
    if not stat.S_ISREG(info.st_mode):
        raise LocalEnvError('LOCAL_PRIVATE_ENV_NOT_REGULAR_FILE')
    if info.st_uid != os.getuid() or info.st_mode & 0o077:
        raise LocalEnvError('LOCAL_PRIVATE_ENV_PERMISSIONS_REQUIRE_OWNER_0600')
    values = dotenv_values(str(path))
    for name in LOCAL_KEYS:
        value = values.get(name)
        if value and not environ.get(name):
            environ[name] = value
    return True
