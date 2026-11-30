#!/usr/bin/env python3
"""Apply the E7-A2C10 staged HBA change with drift checks and rollback.

Only for postgres-db, never Airflow/Superset. Python standard library only.
"""
import argparse
import difflib
import hashlib
import os
from pathlib import Path
import re
import shlex
import subprocess
import sys
import tempfile
from datetime import datetime, timezone

CONTAINER = 'postgres-db'
DB = 'coreanalytics_c1_test'
STAGED = Path.home() / 'e7a2c10-hba-stage'
EXPECTED = [
    re.compile(r'^([ \t]*local[ \t]+all[ \t]+all[ \t]+)trust(?=[ \t]*(?:#.*)?$)', re.I | re.M),
    re.compile(r'^([ \t]*host[ \t]+all[ \t]+all[ \t]+127\.0\.0\.1/32[ \t]+)trust(?=[ \t]*(?:#.*)?$)', re.I | re.M),
    re.compile(r'^([ \t]*host[ \t]+all[ \t]+all[ \t]+::1/128[ \t]+)trust(?=[ \t]*(?:#.*)?$)', re.I | re.M),
]

def run(args, *, check=True, **kw):
    cp = subprocess.run(args, capture_output=True, text=True, **kw)
    if check and cp.returncode:
        raise RuntimeError(f"command failed ({cp.returncode}): {shlex.join(args)}\n{cp.stderr.strip()}")
    return cp

def docker(*args, check=True):
    return run(['docker', *args], check=check)

def hba_path():
    out = docker('exec', CONTAINER, 'psql', '-X', '-qAt', '-U', 'postgres', '-d', DB,
                 '-c', 'SHOW hba_file').stdout.strip()
    if not out.startswith('/') or '\n' in out:
        raise RuntimeError('Cannot determine absolute HBA path')
    return out

def verify_staged(original: bytes, candidate: bytes):
    try:
        a, b = original.decode('utf-8'), candidate.decode('utf-8')
    except UnicodeDecodeError as exc:
        raise RuntimeError('HBA files not UTF-8; refusing to change') from exc
    x = a
    for pattern in EXPECTED:
        x, count = pattern.subn(r'\g<1>scram-sha-256', x)
        if count != 1:
            raise RuntimeError(f'Expected exactly one target HBA rule, found {count}: {pattern.pattern}')
    if x != b:
        diff = ''.join(difflib.unified_diff(x.splitlines(True), b.splitlines(True),
                                             fromfile='expected', tofile='staged'))
        raise RuntimeError('Candidate differs from the three allowed changes:\n' + diff[:2500])

def assert_existing_hba(hba: str):
    # Fail closed on symlinks, broken/missing files, or non-default image layout.
    p = shlex.quote(hba)
    cmd = f'test -f {p} && test ! -L {p} && test -w {p}'
    docker('exec', '-u', '0', CONTAINER, 'sh', '-c', cmd)

def capture_live(hba: str, tempdir: Path):
    path = tempdir / 'live.conf'
    docker('cp', f'{CONTAINER}:{hba}', str(path))
    return path.read_bytes()

def reload_postgres():
    # OS-level reload, works even when database password auth is enforced.
    docker('exec', '-u', 'postgres', CONTAINER, 'sh', '-c',
           'test -n "$PGDATA" && pg_ctl reload -D "$PGDATA"')

def install_file(local: Path, hba: str, remote_temp: str):
    # Copy first, set permissions/ownership, then replace atomically in same directory.
    docker('cp', str(local), f'{CONTAINER}:{remote_temp}')
    qh, qt = shlex.quote(hba), shlex.quote(remote_temp)
    docker('exec', '-u', '0', CONTAINER, 'sh', '-c',
           f'chown --reference={qh} {qt} && chmod --reference={qh} {qt} && mv -f {qt} {qh}')

def check_negative_auth():
    # Each connection MUST fail because password is omitted. No actual password is passed.
    addresses = [('socket', []), ('ipv4', ['-h', '127.0.0.1']), ('ipv6', ['-h', '::1'])]
    for label, addr in addresses:
        p = docker('exec', '-e', 'PGPASSFILE=/dev/null', CONTAINER, 'psql', '-X', '-w',
                   '-U', 'postgres', '-d', DB, *addr, '-c', 'SELECT 1', check=False)
        msg = (p.stdout + p.stderr).lower()
        if p.returncode == 0 or 'no password supplied' not in msg:
            raise RuntimeError(f'{label} negative check did not confirm password requirement: ' + msg[:450])
        print(f'PASS: {label} denies access without password')

def validate_hba_parse():
    # psql local TRUST is active until reload, so call before reload.
    sql = "SELECT COALESCE(count(*),0) FROM pg_hba_file_rules WHERE error IS NOT NULL"
    p = docker('exec', CONTAINER, 'psql', '-X', '-qAt', '-U', 'postgres', '-d', DB,
               '-v', 'ON_ERROR_STOP=1', '-c', sql)
    if p.stdout.strip() != '0':
        raise RuntimeError('pg_hba_file_rules reports parse errors: ' + p.stdout.strip())
    print('PASS: staged HBA parses without reported errors')

def restore(backup: str, hba: str):
    qh, qb = shlex.quote(hba), shlex.quote(backup)
    docker('exec', '-u', '0', CONTAINER, 'sh', '-c',
           f'test -f {qb} && cp -p {qb} {qh}')
    reload_postgres()

def main():
    ap = argparse.ArgumentParser(description=__doc__)
    group = ap.add_mutually_exclusive_group(required=True)
    group.add_argument('--preflight', action='store_true')
    group.add_argument('--apply', action='store_true')
    ap.add_argument('--ack-shared-cluster-hba-change', action='store_true')
    args = ap.parse_args()
    if args.apply and not args.ack_shared_cluster_hba_change:
        ap.error('--apply requires --ack-shared-cluster-hba-change')

    orig = (STAGED / 'pg_hba.original.conf').read_bytes()
    cand = (STAGED / 'pg_hba.candidate.conf').read_bytes()
    verify_staged(orig, cand)
    hba = hba_path()
    assert_existing_hba(hba)
    with tempfile.TemporaryDirectory(prefix='e7a2c11-') as d:
        live = capture_live(hba, Path(d))
        if live != orig:
            raise RuntimeError('Live HBA differs from the staged original. Stop; restage with E7-A2C10.')
        print('PASS: live pg_hba.conf matches staged original (SHA256:',
              hashlib.sha256(live).hexdigest()[:16] + ')')
        print('PASS: candidate contains ONLY three approved TRUST -> SCRAM changes')
        if args.preflight:
            print('RESULT: PREFLIGHT PASS, NO POSTGRESQL CHANGE')
            return

        timestamp = datetime.now(timezone.utc).strftime('%Y%m%dT%H%M%SZ')
        backup = hba + f'.e7a2c11-backup-{timestamp}'
        temp = hba + f'.e7a2c11-candidate-{timestamp}'
        qh, qb = shlex.quote(hba), shlex.quote(backup)
        docker('exec', '-u', '0', CONTAINER, 'sh', '-c', f'cp -p {qh} {qb}')
        print('Backup inside container:', backup)
        changed = False
        try:
            path = Path(d) / 'candidate.conf'
            path.write_bytes(cand)
            os.chmod(path, 0o600)
            install_file(path, hba, temp)
            changed = True
            validate_hba_parse()
            reload_postgres()
            check_negative_auth()
            print('RESULT: E7-A2C11 HBA CHANGE APPLIED; NEGATIVE AUTH CHECKS PASS')
            print('Next: run interactive POSITIVE local SCRAM test for postgres.')
            print('Rollback backup:', backup)
        except BaseException:
            if changed:
                print('CHECK FAILED: attempting automatic HBA rollback...', file=sys.stderr)
                try:
                    restore(backup, hba)
                    print('ROLLBACK: original HBA restored and reload requested', file=sys.stderr)
                except Exception as exc:
                    print(f'CRITICAL: AUTOMATIC ROLLBACK FAILED: {exc}', file=sys.stderr)
                    print('Backup path:', backup, file=sys.stderr)
            raise

if __name__ == '__main__':
    try:
        main()
    except Exception as exc:
        print('FAIL:', exc, file=sys.stderr)
        sys.exit(1)
