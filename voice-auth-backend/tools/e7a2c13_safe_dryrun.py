"""E7-A2C13: interactive test-only rollback transfer wrapper.

Runs inside a container sharing postgres-db's network namespace (localhost:5432).
Requires the existing E7-A2C3 candidate transfer script. Never supports commit.
"""
from __future__ import annotations

import getpass
import os
import sys


def main() -> int:
    if len(sys.argv) != 1:
        print('STOP: this wrapper accepts no command-line arguments (dry-run only)')
        return 2
    if os.environ.get('E7A2C2_PG_DSN'):
        print('STOP: unset E7A2C2_PG_DSN; this wrapper prompts securely')
        return 2
    if not os.path.isfile('tools/e7a2c2_voice_candidate_transfer.py'):
        print('STOP: run from voice-auth-backend workspace root')
        return 2
    try:
        import psycopg  # noqa: F401
        from psycopg.conninfo import make_conninfo
    except ImportError:
        print('STOP: psycopg v3 is not installed in this Python environment')
        return 2

    # Refuse accidental external connection targets. This wrapper only works
    # inside postgres-db's network namespace, where 127.0.0.1 is PG loopback.
    # A direct script launch may omit the workspace root from sys.path.
    workspace = os.getcwd()
    if workspace not in sys.path:
        sys.path.insert(0, workspace)
    host = '127.0.0.1'
    port = 5432
    user = 'coreanalytics_e7a2_voice_transfer_login'
    dbname = 'coreanalytics_c1_test'
    print('E7-A2C13: rollback-only biometric transfer check')
    print('Target: 127.0.0.1:5432 / coreanalytics_c1_test')
    print('Login: dedicated transfer account; never postgres or app role')
    print('No --commit option exists in this wrapper; no biometric exports')
    password = getpass.getpass('PostgreSQL transfer password (hidden): ')
    if not password:
        print('STOP: empty password')
        return 2
    dsn = make_conninfo(host=host, port=port, user=user, dbname=dbname,
                        password=password, sslmode='prefer', connect_timeout=5)
    # Existing script checks session_user + effective SET LOCAL ROLE and
    # calls rollback by default. Provide only the minimum required opt-in.
    try:
        from tools import e7a2c2_voice_candidate_transfer as transfer
        os.environ['E7A2C2_PG_DSN'] = dsn
        old_argv = sys.argv
        sys.argv = ['e7a2c2_voice_candidate_transfer.py', '--confirm-read-beam-voice']
        try:
            result = transfer.main()
        finally:
            sys.argv = old_argv
        return int(result)
    except Exception:
        print('STOP: dry-run could not complete (details withheld to protect biometric data)')
        return 3
    finally:
        os.environ.pop('E7A2C2_PG_DSN', None)
        del dsn, password


if __name__ == '__main__':
    raise SystemExit(main())
