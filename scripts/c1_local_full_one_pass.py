#!/usr/bin/env python3
"""CoreAnalyticsV2 local full-stack trial. macOS apps; Docker PostgreSQL only.

Single-command bootstrap and smoke runner. Never edits existing application source.
Does not assert all menu functionality just because HTTP health checks succeed.
"""
from __future__ import annotations

import argparse
import getpass
import importlib.util
import json
import os
from pathlib import Path
import platform
import re
import shutil
import socket
import subprocess
import sys
import time
import urllib.error
import urllib.request
from datetime import datetime

ROOT = Path(__file__).resolve().parents[1]
BACKEND = ROOT / 'voice-auth-backend'
FRONTEND = ROOT / 'voice-dashboard'
VENV = BACKEND / '.venv-local-full'
PRIVATE = BACKEND / 'c1_private_review' / 'local_full_trial'
DB = 'coreanalytics_c1_migration_test'
HOST = '127.0.0.1'
PGPORT = 5433
FLASKPORT = 5011
VITEPORT = 5173
EXPECTED_MENUS = (
    'COMPANY_PERFORMANCE', 'DAILY_TRACKING', 'DASHBOARD_DESIGNER',
    'DATA_STUDIO', 'DATA_STUDIO_CONNECTIONS', 'EXECUTIVE_BRIEFING',
    'FINANCIAL', 'GROUP_MANAGEMENT', 'IOL_USAGE', 'MANAGEMENT',
    'USER_MANAGEMENT',
)


def announce(message):
    print(message, flush=True)


def fail(message):
    raise RuntimeError(message)


def run(args, *, cwd=None, env=None, log=None, timeout=None):
    if log is None:
        return subprocess.run(args, cwd=cwd, env=env, check=True, timeout=timeout)
    with log.open('a', encoding='utf-8') as out:
        out.write(f'\n=== RUN {args[0]} [arguments intentionally not logged] ===\n')
        out.flush()
        proc = subprocess.run(args, cwd=cwd, env=env, stdout=out, stderr=subprocess.STDOUT, timeout=timeout)
    if proc.returncode:
        fail(f'INSTALL/BUILD FAILED (exit {proc.returncode}); review {log}')


def git_status():
    proc = subprocess.run(['git', 'status', '--porcelain'], cwd=ROOT, capture_output=True, text=True)
    if proc.returncode == 0:
        status = [line for line in proc.stdout.splitlines() if line]
        announce(f'Git: {len(status)} pre-existing changed/untracked files, preserved')


def python_candidate():
    candidates = []
    for exe in ('python3.11', 'python3.12'):
        path = shutil.which(exe)
        if path:
            candidates.append(path)
    for path in ('/opt/homebrew/bin/python3.11', '/opt/homebrew/bin/python3.12',
                 '/usr/local/bin/python3.11', '/usr/local/bin/python3.12'):
        if Path(path).exists():
            candidates.append(path)
    for candidate in dict.fromkeys(candidates):
        probe = subprocess.run([candidate, '-c', 'import sys; print(sys.version_info[:2])'], capture_output=True)
        if probe.returncode == 0:
            return candidate
    brew = shutil.which('brew')
    if brew:
        announce('Python 3.11/3.12 unavailable; installing python@3.11 via Homebrew without replacing global Python')
        try:
            run([brew, 'install', 'python@3.11'])
        except (subprocess.CalledProcessError, subprocess.TimeoutExpired):
            fail('Homebrew Python installation failed. Please inspect Homebrew error above.')
        for candidate in ('/opt/homebrew/bin/python3.11', '/usr/local/bin/python3.11', shutil.which('python3.11')):
            if candidate and Path(candidate).exists():
                return candidate
    fail('Python 3.11/3.12 not found. Install Python 3.11 (brew install python@3.11) and rerun. Global Python 3.13 is unchanged.')


def requirements():
    candidates = [BACKEND / 'requirements-local.txt', BACKEND / 'requirements.txt',
                  BACKEND / 'requirements-dev.txt']
    req = next((p for p in candidates if p.is_file()), None)
    if req is None:
        fail('No backend requirements file found. Cannot safely guess full backend dependencies. Upload backend source/requirements for a precise patch.')
    return req


def mac_requirements(original: Path) -> Path:
    """Generate isolated macOS ARM requirements without Linux +cpu wheel pins.

    Never edit the checked-in requirements file. Reject recursive includes and
    remote/editable references that could silently reintroduce incompatible pins.
    """
    if platform.system() != 'Darwin' or platform.machine() != 'arm64':
        fail('This Mac dependency override is only for Darwin arm64.')
    preserved = []
    removed = []
    needs_torchvision = False
    for line in original.read_text(encoding='utf-8').splitlines():
        spec = line.strip()
        low = spec.lower()
        if re.match(r'^(?:-r\b|--requirement\b|-c\b|--constraint\b)', low):
            fail('Nested pip requirement/constraint detected: upload source to resolve CPU wheel pins safely.')
        if re.match(r'^(-e\s|--editable\s)', low):
            fail('Editable requirement detected; manual source review is required.')
        if re.match(r'^(?:torch|torchaudio|torchvision)(?=\[|[<>=!~;@\s#]|$)', low):
            if low.startswith('torchvision'):
                needs_torchvision = True
            removed.append(spec)
            continue
        if 'download.pytorch.org' in low and re.match(
            r'^(?:--index-url|--extra-index-url|--find-links|-f)(?:\s|=)', low
        ):
            removed.append(spec)
            continue
        preserved.append(line)
    if not any('torch' in x.lower() for x in removed):
        announce('Warning: no explicit PyTorch requirement found; using compatible Mac voice pair')
    preserved.extend(['', '# Mac ARM64 trial overrides; upstream requirements.txt is unchanged',
                      'torch==2.7.1', 'torchaudio==2.7.1'])
    if needs_torchvision:
        preserved.append('torchvision==0.22.1')
    PRIVATE.mkdir(parents=True, exist_ok=True)
    os.chmod(PRIVATE, 0o700)
    output = PRIVATE / 'requirements-macos-arm64.txt'
    # This path is private and is created only by the runner. Do not leak any
    # private package repository URLs in the terminal.
    fd = os.open(output, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(fd, 'w', encoding='utf-8') as handle:
        handle.write('\n'.join(preserved) + '\n')
    os.chmod(output, 0o600)
    announce(f'Mac ARM64 requirements generated: {output.relative_to(ROOT)}')
    announce(f'PyTorch-specific original directives replaced: {len(removed)}')
    return output


def ensure_venv(py, *, install, log):
    vpy = VENV / 'bin' / 'python'
    if not vpy.exists():
        announce('Creating isolated .venv-local-full (existing .venv-c1-reconcile untouched)')
        run([py, '-m', 'venv', str(VENV)], cwd=BACKEND)
    req = requirements()
    announce(f'Backend dependency specification: {req.relative_to(ROOT)}')
    if install and shutil.which('odbcinst') is None and shutil.which('brew'):
        announce('Installing unixODBC using Homebrew (needed by pyodbc on macOS)')
        run([shutil.which('brew'), 'install', 'unixodbc'], log=log)
    if install:
        # Source requirements have Linux-style torch==...+cpu constraints; those
        # must not be combined with Apple Silicon wheels. Install via a private
        # Mac-specific derivative, retaining all other declared dependencies.
        mac_req = mac_requirements(req)
        announce('Installing Mac ARM64 backend requirements + native-login dependencies (one resolver pass)')
        run([str(vpy), '-m', 'pip', 'install', '--disable-pip-version-check', '-r', str(mac_req),
             'psycopg[binary]', 'argon2-cffi', 'edge-tts', 'cryptography',
             'pyodbc', 'speechbrain'], cwd=BACKEND, log=log)
    for module in ('flask', 'psycopg', 'argon2', 'edge_tts', 'cryptography', 'pyodbc'):
        check = subprocess.run([str(vpy), '-c', f'import {module}'], capture_output=True, text=True, timeout=30)
        if check.returncode:
            fail(f'Python dependency {module} cannot import in the isolated venv; consult {log}.')
    voice = subprocess.run([str(vpy), '-c', 'from speechbrain.inference.speaker import SpeakerRecognition'],
                           capture_output=True, text=True, timeout=50)
    if voice.returncode:
        err = (voice.stderr.strip().splitlines() or ['import failed'])[-1]
        fail(f'Voice import incompatible in isolated venv: {err}. Full server not started; do not patch torch/torchaudio blindly.')
    announce('PASS: backend imports including Voice and ODBC in isolated venv')
    return vpy


def available(port):
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as sock:
        sock.settimeout(0.3)
        return sock.connect_ex((HOST, port)) != 0


def pg_preflight(vpy, password):
    script = '''
import os, psycopg
from app.services.identity_provider import pg_password_enabled
assert pg_password_enabled(), 'Provider not PostgreSQL'
with psycopg.connect(host='127.0.0.1',port=5433,dbname='coreanalytics_c1_migration_test',
                     user='coreanalytics_app',password=os.environ['CORE_IDENTITY_PG_PASSWORD'],
                     connect_timeout=5) as conn:
    with conn.cursor() as cur:
        cur.execute('SELECT current_database(), current_user')
        assert cur.fetchone() == ('coreanalytics_c1_migration_test', 'coreanalytics_app')
        cur.execute("""SELECT count(*) FROM ca_identity.user_account u
          JOIN ca_identity.user_group_member gm ON gm.user_id=u.user_id
          JOIN ca_identity.user_group g ON gm.group_id=g.group_id
          WHERE lower(u.username)='ronald' AND u.is_active AND NOT u.is_locked
            AND u.password_hash LIKE '$argon2id$%' AND g.group_code='ADMIN' AND g.is_active""")
        assert cur.fetchone()[0] == 1, 'Ronald staging identity not ready'
        cur.execute('SELECT count(*) FROM ca_identity.user_account WHERE is_active AND lower(username)<>%s', ('ronald',))
        assert cur.fetchone()[0] == 0, 'Unexpected active accounts in staging'
        conn.rollback()
print('PASS_C1_PG_STAGING_PREFLIGHT')
'''
    env = build_env(password)
    check = subprocess.run([str(vpy), '-c', script], cwd=BACKEND, env=env, capture_output=True, text=True, timeout=18)
    if check.returncode:
        fail('PostgreSQL staging verification failed. Check coreanalytics_app password, role grants, DB and active users. No app started.\n' + check.stderr[-1500:])
    announce(check.stdout.strip())


def build_env(password):
    env = os.environ.copy()
    env.update({
        'CORE_IDENTITY_PASSWORD_PROVIDER': 'postgres',
        'CORE_IDENTITY_PG_ENABLE_WRITES': 'YES_LOCAL_ONLY',
        'CORE_IDENTITY_PG_HOST': HOST,
        'CORE_IDENTITY_PG_PORT': str(PGPORT),
        'CORE_IDENTITY_PG_DATABASE': DB,
        'CORE_IDENTITY_PG_USER': 'coreanalytics_app',
        'CORE_IDENTITY_PG_PASSWORD': password,
        # Management directories must not silently fall back to BEAM while
        # native PostgreSQL login is active. Enable staging-only PG reads.
        'CORE_IDENTITY_PG_MANAGEMENT_READ_PROVIDER': 'postgres',
        # The group-candidate branch has an independent enablement/session
        # domain. Until that full candidate is verified, route both directory
        # GETs through the PG read provider and fail closed on mutations.
        'CORE_C1_GROUP_CANDIDATE': 'DISABLED_LOCAL_READ_ONLY',
        'CORE_C1_GROUP_PG_DATABASE': DB,
        'PYTHONDONTWRITEBYTECODE': '1',
        'PYTHONUNBUFFERED': '1',
    })
    return env


def write_runtime():
    # File added under tests only; existing server.py and blueprints are unchanged.
    runtime = BACKEND / 'tests' / 'run_c1_local_full_runtime.py'
    content = '''"""C1 one-pass local full Flask runner. Never run in production."""
import os
from flask import request, jsonify

assert os.environ.get('CORE_IDENTITY_PASSWORD_PROVIDER') == 'postgres'
assert os.environ.get('CORE_IDENTITY_PG_HOST') == '127.0.0.1'
assert os.environ.get('CORE_IDENTITY_PG_DATABASE') == 'coreanalytics_c1_migration_test'
assert os.environ.get('CORE_IDENTITY_PG_USER') == 'coreanalytics_app'
assert os.environ.get('CORE_IDENTITY_PG_ENABLE_WRITES') == 'YES_LOCAL_ONLY'

from server import app
from app.services.identity_provider import pg_password_enabled
assert pg_password_enabled(), 'Postgres provider changed during server imports'
assert os.environ.get('CORE_IDENTITY_PG_DATABASE') == 'coreanalytics_c1_migration_test'

# Local-only safety fence: authentication remains real; non-identity writes are
# deliberately disabled until the downstream Data Studio storage is proven safe.
@app.before_request
def _c1_external_write_fence():
    if request.method in ('GET', 'HEAD', 'OPTIONS'):
        return None
    route = request.path.rstrip('/')
    if route.startswith('/api/auth/') or route.startswith('/api/management/'):
        return None  # Underlying authorization/CSRF/PG guards remain mandatory.
    return jsonify({'success': False, 'code': 'C1_LOCAL_STUDIO_WRITE_BLOCKED',
                    'message': 'Local trial: non-identity writes blocked until datastore isolation verified.'}), 423

print('PASS_C1_FULL_SERVER_IMPORT', flush=True)
print('REGISTERED_ROUTES', len(list(app.url_map.iter_rules())), flush=True)
import json
from pathlib import Path
route_file = Path('c1_private_review/local_full_trial/registered_routes.json')
route_file.parent.mkdir(parents=True, exist_ok=True)
route_file.write_text(json.dumps([{'rule': r.rule, 'methods': sorted(r.methods - {'HEAD', 'OPTIONS'})} for r in app.url_map.iter_rules()], indent=2))
print('LOCAL_STUDIO_WRITE_FENCE_ACTIVE', flush=True)
app.run(host='127.0.0.1', port=5011, debug=False, use_reloader=False)
'''
    if runtime.exists() and runtime.read_text() != content:
        fail(f'Existing local runtime differs, refusing overwrite: {runtime}')
    runtime.parent.mkdir(parents=True, exist_ok=True)
    if not runtime.exists():
        runtime.write_text(content, encoding='utf-8')
    return runtime


def http_code(url):
    try:
        with urllib.request.urlopen(url, timeout=3) as response:
            return response.status
    except urllib.error.HTTPError as err:
        return err.code
    except (urllib.error.URLError, TimeoutError, OSError):
        return None


def await_http(url, allowed, process, timeout=70):
    stop = time.monotonic() + timeout
    while time.monotonic() < stop:
        if process.poll() is not None:
            return None
        status = http_code(url)
        if status in allowed:
            return status
        time.sleep(0.8)
    return None


def report(status, *, backend_url=None, frontend_url=None, problems=(), paths=()):
    PRIVATE.mkdir(parents=True, exist_ok=True)
    data = {
        'date_local': datetime.now().astimezone().isoformat(),
        'status': status,
        'backend': backend_url,
        'frontend': frontend_url,
        'postgres_only_docker': True,
        'staging_database': DB,
        'production_modified_by_launcher': False,
        'menus_expected': list(EXPECTED_MENUS),
        'functional_menu_tests': 'NOT_TESTED_UNTIL_BROWSER_LOGIN',
        'data_studio_writes': 'BLOCKED_BY_LOCAL_SAFETY_FENCE',
        'problems': list(problems),
        'files_created_by_launcher': [str(path) for path in paths],
    }
    (PRIVATE / 'summary.json').write_text(json.dumps(data, indent=2), encoding='utf-8')
    announce(f'Report: {PRIVATE / "summary.json"}')


def collect_management_guard_sources():
    """Collect only missing guard source files when startup gate verification fails."""
    import zipfile
    paths = (
        'app/services/management_pg_read_repository.py',
        'app/services/management_pg_group_candidate.py',
        'app/services/management_pg_group_read_candidate.py',
        'app/services/management_pg_group_test_session_verifier.py',
        'app/services/management_pg_authorization.py',
        'app/services/management_pg_write_repository.py',
        'app/services/identity_pg_connection.py',
        'app/services/session_security.py',
    )
    dest = PRIVATE / 'management_guard_sources.zip'
    with zipfile.ZipFile(dest, 'w', compression=zipfile.ZIP_DEFLATED) as archive:
        for name in paths:
            path = BACKEND / name
            if path.is_file():
                archive.write(path, name)
    os.chmod(dest, 0o600)
    return dest


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--no-install', action='store_true', help='Use existing .venv-local-full')
    args = parser.parse_args()
    if platform.system() != 'Darwin':
        fail('This package is for the user Mac; do not run on a Docker host.')
    if not BACKEND.is_dir() or not FRONTEND.is_dir() or not (BACKEND / 'server.py').exists():
        fail(f'Unexpected repository layout: {ROOT}')
    if not (FRONTEND / 'vite.config.ts').exists():
        fail('vite.config.ts missing; cannot verify proxy target')
    config = (FRONTEND / 'vite.config.ts').read_text(encoding='utf-8')
    if 'CORE_DEV_API_TARGET' not in config or '/voice-api' not in config:
        fail('Vite proxy does not match the known safe configuration; refuse to start')
    if shutil.which('npm') is None:
        fail('npm is unavailable. Install Node.js LTS and rerun this same command.')
    if not available(FLASKPORT):
        fail('Port 5011 already in use (likely old minimal trial). Stop that terminal with Ctrl+C, then rerun this same command. Existing process left untouched.')
    if not available(VITEPORT):
        fail('Port 5173 already in use (likely old Vite). Stop old frontend with Ctrl+C, then rerun. Existing process left untouched.')
    PRIVATE.mkdir(parents=True, exist_ok=True)
    os.chmod(PRIVATE, 0o700)
    pip_log = PRIVATE / 'install.log'
    backend_log = PRIVATE / 'backend.log'
    vite_log = PRIVATE / 'vite.log'
    git_status()
    py = python_candidate()
    announce(f'Isolated Python interpreter: {py}')
    vpy = ensure_venv(py, install=not args.no_install, log=pip_log)
    announce('Checking frontend dependencies/build')
    if not (FRONTEND / 'node_modules').exists():
        lock = FRONTEND / 'package-lock.json'
        run(['npm', 'ci' if lock.is_file() else 'install'], cwd=FRONTEND, log=PRIVATE / 'npm-install.log')
    run(['npm', 'run', 'build'], cwd=FRONTEND, log=PRIVATE / 'vite-build.log')
    announce('PASS_C1_FRONTEND_BUILD')
    pg_password = getpass.getpass('PostgreSQL password for coreanalytics_app (not ronald): ')
    if not pg_password:
        fail('Empty PostgreSQL role password')
    pg_preflight(vpy, pg_password)
    runtime = write_runtime()
    env = build_env(pg_password)
    env['CORE_DEV_API_TARGET'] = f'http://{HOST}:{FLASKPORT}'
    with backend_log.open('w', encoding='utf-8') as out:
        bp = subprocess.Popen([str(vpy), '-u', '-m', 'tests.run_c1_local_full_runtime'], cwd=BACKEND, env=env,
                              stdout=out, stderr=subprocess.STDOUT)
    with vite_log.open('w', encoding='utf-8') as out:
        fp = subprocess.Popen(['npm', 'run', 'dev', '--', '--host', HOST,
                               '--port', str(VITEPORT), '--strictPort'],
                              cwd=FRONTEND, env=env, stdout=out, stderr=subprocess.STDOUT)
    try:
        login = await_http(f'http://{HOST}:{FLASKPORT}/api/auth/login', {405}, bp)
        frontend = await_http(f'http://{HOST}:{VITEPORT}/', {200}, fp)
        proxy = http_code(f'http://{HOST}:{VITEPORT}/voice-api/api/auth/login')
        if login != 405 or frontend != 200 or proxy != 405:
            report('FAIL_STARTUP_OR_PROXY', problems=[f'backend={login}', f'frontend={frontend}', f'proxy={proxy}',
                  f'inspect logs: {backend_log}, {vite_log}'], paths=[runtime])
            fail('Backend or proxy smoke not ready. No success claimed. Inspect local logs in c1_private_review/local_full_trial.')
        announce('PASS_C1_FULL_BACKEND_HTTP (POST login route responds 405 to GET)')
        announce('PASS_C1_VITE_FRONTEND_HTTP')
        announce('PASS_C1_VITE_PROXY_TO_5011')
        # Anonymous GET must be rejected as SESSION_INVALID (401), rather than
        # reporting PG_MANAGEMENT_CONFIG_INVALID (503) or falling back to BEAM.
        # This checks the local read provider gate without needing user secrets.
        mgmt_codes = {
            'users': http_code(f'http://{HOST}:{FLASKPORT}/api/management/users?page=1&page_size=1&status=all'),
            'groups': http_code(f'http://{HOST}:{FLASKPORT}/api/management/groups?page=1&page_size=1&status=all'),
        }
        if mgmt_codes != {'users': 401, 'groups': 401}:
            guard_bundle = collect_management_guard_sources()
            report('BLOCKED_MANAGEMENT_PG_READ_CONFIG',
                   problems=[f'Anonymous management guard codes: {mgmt_codes}; expected 401 for both.',
                             'PG read configuration is incomplete; BEAM fallback must stay disabled.'],
                   paths=[runtime, guard_bundle])
            fail(f'Management PostgreSQL read guard not ready: {mgmt_codes}; expected 401 for both. '
                 f'Upload {guard_bundle} so we can patch the exact backend guard requirements. '
                 'BEAM fallback remains disabled.')
        announce('PASS_C1_MANAGEMENT_PG_READ_GUARDS (401 when unauthenticated; no BEAM fallback)')
        announce('Browser: http://127.0.0.1:5173 — login ronald with existing native test password')
        announce('Data Studio non-identity write operations are blocked until isolated storage is confirmed.')
        report('HTTP_READY_NOT_ALL_MENUS_VERIFIED', backend_url=f'http://{HOST}:{FLASKPORT}',
               frontend_url=f'http://{HOST}:{VITEPORT}', paths=[runtime])
        announce('Press Ctrl+C to stop only these two locally launched processes.')
        while bp.poll() is None and fp.poll() is None:
            time.sleep(1)
        fail('One local process stopped unexpectedly; inspect backend.log and vite.log')
    except KeyboardInterrupt:
        announce('Stopping local trial processes (no Docker containers touched)')
    finally:
        for process in (fp, bp):
            if process.poll() is None:
                process.terminate()
        for process in (fp, bp):
            try:
                process.wait(timeout=8)
            except subprocess.TimeoutExpired:
                process.kill()


if __name__ == '__main__':
    try:
        main()
    except (RuntimeError, subprocess.CalledProcessError, subprocess.TimeoutExpired) as exc:
        announce('STOP: ' + str(exc))
        try:
            report('BLOCKED_SETUP_OR_STARTUP', problems=[str(exc)])
        except Exception:
            pass
        raise SystemExit(1)
