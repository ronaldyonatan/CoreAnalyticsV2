#!/usr/bin/env python3
"""E7-A2C6: scoped, reversible HBA barrier for the dormant voice transfer login.

This is NOT a substitute for hardening pre-existing trust rules for other roles.
No passwords, role changes, data access or migration are performed.
"""
from __future__ import annotations

import argparse
import os
import pathlib
import subprocess
import sys
import tempfile
from datetime import datetime, timezone

ROLE = 'coreanalytics_e7a2_voice_transfer_login'
DB = 'coreanalytics_c1_test'
BEGIN = '# BEGIN CoreAnalytics E7-A2C6 transfer-login guard (managed)'
END = '# END CoreAnalytics E7-A2C6 transfer-login guard (managed)'
FRAGMENT = '\n'.join((
    BEGIN,
    f'local   {DB}   {ROLE}   scram-sha-256',
    f'local   all   {ROLE}   reject',
    f'host    {DB}   {ROLE}   127.0.0.1/32   scram-sha-256',
    f'host    {DB}   {ROLE}   ::1/128   scram-sha-256',
    f'host    all   {ROLE}   all   reject',
    END,
)) + '\n'


class Stop(RuntimeError):
    pass


def run(*args: str, input_bytes: bytes | None = None) -> str:
    result = subprocess.run(args, input=input_bytes, stdout=subprocess.PIPE,
                            stderr=subprocess.PIPE, check=False)
    if result.returncode:
        raise Stop(f'command failed ({args[0]} {args[1] if len(args) > 1 else ""}); details withheld')
    return result.stdout.decode('utf-8', errors='replace').strip()


def pg(container: str, sql: str) -> str:
    return run('docker', 'exec', '-i', container, 'psql', '-X', '-q', '-A', '-t',
               '-v', 'ON_ERROR_STOP=1', '-U', 'postgres', '-d', DB, '-c', sql)


def inspect(container: str):
    db = pg(container, 'SELECT current_database()')
    if db != DB:
        raise Stop('connected to unexpected database')
    role_state = pg(container, f"SELECT rolcanlogin::text || ',' || rolinherit::text || ',' || (rolpassword IS NOT NULL)::text FROM pg_authid WHERE rolname='{ROLE}'")
    if role_state != 'false,false,false' and role_state != 'f,f,f':
        raise Stop('transfer login must remain NOLOGIN NOINHERIT with no password')
    hba = pg(container, 'SHOW hba_file')
    if not hba.startswith('/') or '\n' in hba:
        raise Stop('unexpected HBA path')
    errors = pg(container, 'SELECT count(*) FROM pg_hba_file_rules WHERE error IS NOT NULL')
    if errors != '0':
        raise Stop('existing pg_hba.conf has parsing errors')
    return hba


def verify(container: str):
    hba = inspect(container)
    # Verify the intended 5 rules are the FIRST applicable rules for this login.
    out = pg(container, """SELECT type || '|' || array_to_string(database,',') || '|' ||
         array_to_string(user_name,',') || '|' || coalesce(address,'') || '|' || auth_method
         FROM pg_hba_file_rules WHERE error IS NULL ORDER BY line_number LIMIT 5""")
    found = [line.split('|') for line in out.splitlines()]
    expected = [
        ['local', DB, ROLE, '', 'scram-sha-256'],
        ['local', 'all', ROLE, '', 'reject'],
        ['host', DB, ROLE, '127.0.0.1', 'scram-sha-256'],
        ['host', DB, ROLE, '::1', 'scram-sha-256'],
        ['host', 'all', ROLE, 'all', 'reject'],
    ]
    if found != expected:
        raise Stop('expected first-five HBA rules not found in exact order')
    print('PASS: transfer login remains NOLOGIN, passwordless; targeted guard parsed')
    print('NOTE: existing TRUST for other PostgreSQL roles is NOT remediated')
    print('HBA path checked; no biometric transfer performed')


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--container', default='postgres-db')
    modes = parser.add_mutually_exclusive_group(required=True)
    modes.add_argument('--plan', action='store_true')
    modes.add_argument('--apply', action='store_true')
    modes.add_argument('--verify', action='store_true')
    parser.add_argument('--ack-shared-cluster-hba-change', action='store_true')
    args = parser.parse_args()
    try:
        if args.verify:
            verify(args.container)
            return 0
        hba = inspect(args.container)
        print('TEST DATABASE:', DB)
        print('ROLE:', ROLE, '(NOLOGIN, no password)')
        print('HBA path:', hba)
        print('Rules proposed at BEGINNING of pg_hba.conf:')
        print(FRAGMENT)
        if args.plan:
            print('PLAN ONLY: no changes made')
            return 0
        if not args.ack_shared_cluster_hba_change:
            raise Stop('requires --ack-shared-cluster-hba-change for apply')
        with tempfile.TemporaryDirectory(prefix='ca_e7a2c6_') as d:
            original = pathlib.Path(d) / 'original_hba.conf'
            revised = pathlib.Path(d) / 'revised_hba.conf'
            run('docker', 'cp', f'{args.container}:{hba}', str(original))
            content = original.read_bytes()
            if BEGIN.encode() in content or END.encode() in content:
                raise Stop('guard marker already exists; refusing duplicate change')
            revised.write_bytes(FRAGMENT.encode() + content)
            # Preserve original mode and owner when copying across Docker boundary.
            stat = run('docker', 'exec', '-u', '0', args.container,
                       'stat', '-c', '%u:%g %a', hba).split()
            if len(stat) != 2:
                raise Stop('could not determine original HBA ownership/mode')
            # Keep an independently recoverable backup inside the container.
            backup = hba + '.e7a2c6.prechange.bak'
            run('docker', 'exec', '-u', '0', args.container,
                'cp', '-p', '--', hba, backup)
            try:
                run('docker', 'cp', str(revised), f'{args.container}:{hba}')
                run('docker', 'exec', '-u', '0', args.container, 'chown', stat[0], hba)
                run('docker', 'exec', '-u', '0', args.container, 'chmod', stat[1], hba)
                if pg(args.container, 'SELECT count(*) FROM pg_hba_file_rules WHERE error IS NOT NULL') != '0':
                    raise Stop('new HBA failed parsing validation')
                if pg(args.container, 'SELECT pg_reload_conf()') != 't':
                    raise Stop('PostgreSQL refused reload signal')
                # Don't use verify here: it requires NOLOGIN & read-only status,
                # and will also check that HBA rules were successfully parsed.
                verify(args.container)
            except Exception:
                run('docker', 'exec', '-u', '0', args.container, 'cp', '-p', '--', backup, hba)
                pg(args.container, 'SELECT pg_reload_conf()')
                raise
        print('PASS: scoped guard installed; backup preserved in container')
        print('DO NOT enable transfer yet: other trust HBA rules remain')
        return 0
    except (Stop, OSError) as exc:
        print('STOP:', exc, file=sys.stderr)
        return 2


if __name__ == '__main__':
    sys.exit(main())
