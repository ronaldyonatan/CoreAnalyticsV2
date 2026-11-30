#!/usr/bin/env python3
"""E7-A2C10: fail-closed HBA candidate builder. Never applies/reloads config."""
import argparse
import difflib
import os
from pathlib import Path
import re
import subprocess
import sys

HBA = '/var/lib/postgresql/data/pg_hba.conf'
CONTAINER = 'postgres-db'
GUARD_BEGIN = '# BEGIN CoreAnalytics E7-A2C6 transfer-login guard (managed)'
GUARD_END = '# END CoreAnalytics E7-A2C6 transfer-login guard (managed)'


def transform(original):
    if original.count(GUARD_BEGIN) != 1 or original.count(GUARD_END) != 1:
        raise ValueError('E7-A2C6 guard markers missing or duplicated; refusing change')
    begin = original.index(GUARD_BEGIN)
    end = original.index(GUARD_END)
    if begin >= end:
        raise ValueError('E7-A2C6 guard ordering invalid')
    lines = original.splitlines(keepends=True)
    updated = []
    changed = []
    inside_guard = False
    for line_no, line in enumerate(lines, 1):
        if GUARD_BEGIN in line:
            inside_guard = True
        code = line.split('#', 1)[0].strip()
        tokens = code.split()
        if not inside_guard and tokens:
            if tokens[-1] == 'trust' and (
                tokens[:3] == ['local', 'all', 'all'] or
                (len(tokens) == 5 and tokens[:3] == ['host', 'all', 'all']
                 and tokens[3] in ('127.0.0.1/32', '::1/128'))
            ):
                # Preserve comments/spacing by replacing only the auth_method token.
                matched = re.match(r'^(.*?\s)trust(\s*(?:#.*)?\r?\n?)$', line)
                if not matched:
                    raise ValueError(f'Unexpected HBA formatting on line {line_no}')
                line = matched.group(1) + 'scram-sha-256' + matched.group(2)
                changed.append((line_no, tokens[0], tokens[1], tokens[2]))
        updated.append(line)
        if GUARD_END in line:
            inside_guard = False
    if inside_guard:
        raise ValueError('Unclosed E7-A2C6 guard')
    if len(changed) != 3 or {x[1] for x in changed} != {'local', 'host'}:
        raise ValueError(f'Expected exactly three generic local/loopback trust rules, found {len(changed)}; refusing')
    candidate = ''.join(updated)
    if candidate.count(GUARD_BEGIN) != 1 or candidate.count(GUARD_END) != 1:
        raise ValueError('Guard changed unexpectedly')
    assert candidate[begin:candidate.index(GUARD_END)] == original[begin:end]
    return candidate, changed


def main():
    ap = argparse.ArgumentParser(description='Prepare HBA candidate; NEVER deploys or reloads PostgreSQL')
    ap.add_argument('--plan', action='store_true', help='Print proposed changes only (default)')
    ap.add_argument('--stage', action='store_true', help='Save local restrictive backup and candidate, no apply')
    ap.add_argument('--out-dir', default=str(Path.home() / 'e7a2c10-hba-stage'))
    args = ap.parse_args()
    if args.plan and args.stage:
        ap.error('Choose --plan or --stage')
    p = subprocess.run(['docker', 'exec', CONTAINER, 'cat', HBA], capture_output=True, text=True)
    if p.returncode:
        raise SystemExit('ERROR: could not read HBA from postgres-db: ' + p.stderr.strip())
    old = p.stdout
    candidate, changes = transform(old)
    print('E7-A2C10: candidate only; PostgreSQL configuration NOT CHANGED')
    for line, typ, db, role in changes:
        print(f'  line {line}: {typ} {db} {role} trust -> scram-sha-256')
    print('  E7-A2C6 transfer-login guard preserved')
    print('  replication trust rules deliberately unchanged (separate review required)')
    if args.stage:
        out_dir = Path(args.out_dir).expanduser()
        out_dir.mkdir(mode=0o700, parents=True, exist_ok=True)
        os.chmod(out_dir, 0o700)
        for name, content in [('pg_hba.original.conf', old), ('pg_hba.candidate.conf', candidate)]:
            dest = out_dir / name
            fd = os.open(dest, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
            with os.fdopen(fd, 'w') as f:
                f.write(content)
            print(f'  staged: {dest} (mode 0600)')
        print('STAGED ONLY: no docker cp, no pg_reload_conf, no production changes')
    else:
        diff = list(difflib.unified_diff(old.splitlines(), candidate.splitlines(), fromfile='pg_hba.conf', tofile='candidate', lineterm=''))
        print('\n'.join(diff[:45]))
    print('PASS: E7-A2C10 PLAN/STAGE (NO HBA MUTATION)')


if __name__ == '__main__':
    main()
