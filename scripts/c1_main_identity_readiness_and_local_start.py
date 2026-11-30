#!/usr/bin/env python3
"""CoreAnalyticsV2: inspect existing MAIN Identity, optionally start local apps.

No Identity migration or automatic GRANTs. Docker is used only for PostgreSQL
backup. Main receives writes only if the user explicitly consents AND then
signs in through the browser; runtime fences non-login mutations.
"""
from __future__ import annotations

import argparse
import getpass
import json
import os
from pathlib import Path
import secrets
import signal
import socket
import subprocess
import sys
import time
import urllib.error
import urllib.request
from datetime import datetime, timezone

ROOT = Path(__file__).resolve().parents[1]
BACKEND = ROOT / 'voice-auth-backend'
FRONTEND = ROOT / 'voice-dashboard'
PYTHON = BACKEND / '.venv-local-full' / 'bin' / 'python'
SOURCE = 'coreanalytics_c1_migration_test'
TARGET = 'coreanalytics'
HOST, PGPORT = '127.0.0.1', 5433
FLASKPORT, VITEPORT = 5011, 5173
APP_ROLE = 'coreanalytics_app'
REPORT_DIR = Path.home() / 'CoreAnalyticsV2-private-backups' / 'c1-coreanalytics-promotion'
RUNTIME = BACKEND / 'tests' / 'run_c1_local_main_guarded.py'


def stop(message):
    raise RuntimeError(message)


def progress(message):
    print(message, flush=True)


def connect(db, user, password, *, readonly=True):
    import psycopg
    from psycopg.rows import dict_row
    return psycopg.connect(
        host=HOST, port=PGPORT, dbname=db, user=user, password=password,
        row_factory=dict_row, connect_timeout=8,
        options='-c statement_timeout=20000' + (' -c default_transaction_read_only=on' if readonly else ''),
        application_name='c1_local_main_readiness',
    )


def scalar(conn, sql, params=None):
    row = conn.execute(sql, params).fetchone() if params is not None else conn.execute(sql).fetchone()
    return next(iter(row.values()))


def ronald_info(conn):
    rows = conn.execute('''
       SELECT u.user_id, u.is_active, u.is_locked, u.password_hash
       FROM ca_identity.user_account u WHERE lower(u.username)='ronald'
    ''').fetchall()
    if len(rows) != 1:
        stop('Expected exactly one ronald in this database; no changes made')
    user = rows[0]
    groups = conn.execute('''
       SELECT g.group_code, g.is_active
       FROM ca_identity.user_group_member m
       JOIN ca_identity.user_group g ON g.group_id=m.group_id
       WHERE m.user_id=%s
    ''', (user['user_id'],)).fetchall()
    menus = conn.execute('''
        SELECT DISTINCT menu.menu_code
        FROM ca_identity.user_group_member m
        JOIN ca_identity.user_group g ON g.group_id=m.group_id AND g.is_active
        JOIN ca_identity.group_menu_access access ON access.group_id=g.group_id AND access.can_view
        JOIN ca_identity.menu menu ON menu.menu_id=access.menu_id AND menu.is_active
        WHERE m.user_id=%s ORDER BY menu.menu_code
    ''', (user['user_id'],)).fetchall()
    return user, groups, {r['menu_code'] for r in menus}


def role_privileges(conn):
    if not scalar(conn, 'SELECT EXISTS(SELECT 1 FROM pg_roles WHERE rolname=%s)', (APP_ROLE,)):
        return {'role_exists': False}

    checks = {'role_exists': True}
    checks['database_connect'] = bool(scalar(conn,
        'SELECT has_database_privilege(%s,%s,%s)', (APP_ROLE, TARGET, 'CONNECT')))
    checks['schema_usage'] = bool(scalar(conn,
        'SELECT has_schema_privilege(%s,%s,%s)', (APP_ROLE, 'ca_identity', 'USAGE')))

    for table in ['user_account','user_group','user_group_member','menu',
                  'group_menu_access','user_session','voice_profile']:
        checks[f'{table}.SELECT'] = bool(scalar(conn,
            'SELECT has_table_privilege(%s,%s,%s)',
            (APP_ROLE, 'ca_identity.' + table, 'SELECT')))
    # Login only needs login_log_id SELECT (rather than all login events).
    checks['login_event.login_log_id.SELECT'] = bool(scalar(conn,
        'SELECT has_column_privilege(%s,%s,%s,%s)',
        (APP_ROLE, 'ca_identity.login_event','login_log_id','SELECT')))
    checks['user_session.INSERT'] = bool(scalar(conn,
        'SELECT has_table_privilege(%s,%s,%s)',
        (APP_ROLE, 'ca_identity.user_session','INSERT')))
    checks['login_event.INSERT'] = bool(scalar(conn,
        'SELECT has_table_privilege(%s,%s,%s)',
        (APP_ROLE, 'ca_identity.login_event','INSERT')))
    for column in ('failed_login_count','last_failed_login_at','is_locked',
                   'locked_at','lock_reason','updated_at'):
        checks[f'user_account.{column}.UPDATE'] = bool(scalar(conn,
            'SELECT has_column_privilege(%s,%s,%s,%s)',
            (APP_ROLE, 'ca_identity.user_account',column,'UPDATE')))
    for column in ('revoked_at','revoked_reason'):
        checks[f'user_session.{column}.UPDATE'] = bool(scalar(conn,
            'SELECT has_column_privilege(%s,%s,%s,%s)',
            (APP_ROLE, 'ca_identity.user_session',column,'UPDATE')))
    sequence = scalar(conn,
        "SELECT pg_get_serial_sequence('ca_identity.login_event','login_log_id')")
    if sequence:
        checks['login_event_sequence.USAGE'] = bool(scalar(conn,
            'SELECT has_sequence_privilege(%s,%s,%s)', (APP_ROLE, sequence, 'USAGE')))
    return checks


def port_free(port):
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as sock:
        sock.settimeout(.4)
        return sock.connect_ex((HOST, port)) != 0


def save_report(data):
    REPORT_DIR.mkdir(mode=0o700, parents=True, exist_ok=True)
    os.chmod(REPORT_DIR, 0o700)
    name = REPORT_DIR / ('main_readiness_' + datetime.now(timezone.utc).strftime('%Y%m%dT%H%M%SZ') +
                         '_' + secrets.token_hex(3) + '.json')
    with name.open('x', encoding='utf-8') as fp:
        os.fchmod(fp.fileno(), 0o600)
        json.dump(data, fp, indent=2, ensure_ascii=False)
        fp.write('\n')
    progress('REPORT: ' + str(name))
    return name


def backup_main(pgpass):
    """Full local dump of existing DB; no DB changes, no credentials in commands."""
    if not subprocess.run(['docker', 'inspect', 'postgres-db'],
                          stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL).returncode == 0:
        stop('postgres-db Docker container not accessible for mandatory backup')
    filename = REPORT_DIR / ('coreanalytics_pre_local_switch_' +
              datetime.now(timezone.utc).strftime('%Y%m%dT%H%M%SZ') + '_' + secrets.token_hex(3) + '.dump')
    command = ('IFS= read -r PGPASSWORD; export PGPASSWORD; '
               'exec pg_dump -h 127.0.0.1 -p 5432 -U postgres -d coreanalytics --format=custom')
    with filename.open('xb') as out:
        os.fchmod(out.fileno(), 0o600)
        proc = subprocess.run(['docker', 'exec', '-i', 'postgres-db', 'sh', '-c', command],
                              input=(pgpass+'\n').encode(), stdout=out,
                              stderr=subprocess.PIPE, timeout=1500)
    if proc.returncode or filename.stat().st_size < 128:
        filename.unlink(missing_ok=True)
        stop('Backup database coreanalytics failed: ' +
             proc.stderr.decode('utf-8', errors='replace')[-600:])
    progress('PASS_MAIN_FULL_BACKUP: ' + str(filename))
    progress('IMPORTANT: keep this dump private; do not upload it into chat.')
    return filename


RUNTIME_CONTENT = '''"""Dedicated MAIN Identity local runtime. Created by guarded main launcher."""
import os
from flask import request, jsonify
assert os.getenv('CORE_IDENTITY_PASSWORD_PROVIDER') == 'postgres'
assert os.getenv('CORE_IDENTITY_PG_HOST') == '127.0.0.1'
assert os.getenv('CORE_IDENTITY_PG_DATABASE') == 'coreanalytics'
assert os.getenv('CORE_IDENTITY_PG_USER') == 'coreanalytics_app'
assert os.getenv('CORE_IDENTITY_PG_ENABLE_WRITES') == 'YES_LOCAL_ONLY'
from server import app
from app.services.identity_provider import pg_password_enabled
assert pg_password_enabled()
@app.before_request
def _c1_main_write_fence():
    # BEAM/Data Studio writes and all management changes remain DISABLED.
    # This deliberately permits only password login and session logout writes
    # to ca_identity on the MAIN database, with normal guards still mandatory.
    if request.method in ('GET', 'HEAD', 'OPTIONS'):
        return None
    if request.path.rstrip('/') in ('/api/auth/login', '/api/auth/logout'):
        return None
    return jsonify({'success': False, 'code': 'C1_MAIN_LOCAL_WRITE_FENCE',
        'message': 'Only local password login/logout is enabled for MAIN Identity.'}), 423
import json
from pathlib import Path
print('PASS_C1_MAIN_SERVER_IMPORT', flush=True)
print('REGISTERED_ROUTES', len(list(app.url_map.iter_rules())), flush=True)
print('MAIN_DB_ONLY_IDENTITY_LOCAL_LOGIN_LOGOUT; OTHER_WRITES_BLOCKED', flush=True)
app.run(host='127.0.0.1', port=5011, debug=False, use_reloader=False)
'''


def ensure_runtime():
    RUNTIME.parent.mkdir(parents=True, exist_ok=True)
    if RUNTIME.exists():
        if RUNTIME.read_text(encoding='utf-8') != RUNTIME_CONTENT:
            stop('Existing local MAIN runtime differs. Refuse overwrite: ' + str(RUNTIME))
    else:
        RUNTIME.write_text(RUNTIME_CONTENT, encoding='utf-8')
    return RUNTIME


def code(url):
    try:
        with urllib.request.urlopen(url, timeout=4) as response:
            return response.status
    except urllib.error.HTTPError as exc:
        return exc.code
    except Exception:
        return None


def wait_http(url, want, proc, timeout=80):
    until = time.monotonic() + timeout
    while time.monotonic() < until:
        if proc.poll() is not None:
            break
        val = code(url)
        if val in want:
            return val
        time.sleep(.8)
    return None


def launch(app_password):
    if not PYTHON.exists():
        stop('Full local Python env not present; use previous successful .venv-local-full')
    if not (FRONTEND / 'node_modules').is_dir():
        stop('Frontend node_modules missing. Do not run automatic npm installation in MAIN trial.')
    if not (FRONTEND / 'vite.config.ts').exists():
        stop('vite.config.ts not found')
    vite_conf = (FRONTEND / 'vite.config.ts').read_text(encoding='utf-8')
    if 'CORE_DEV_API_TARGET' not in vite_conf or '/voice-api' not in vite_conf:
        stop('Vite proxy configuration changed; stop rather than route to wrong backend')
    if not port_free(FLASKPORT) or not port_free(VITEPORT):
        stop('Port 5011/5173 in use. Stop old LOCAL runners with Ctrl+C, do not kill other processes.')
    ensure_runtime()
    local_logs = BACKEND / 'c1_private_review' / 'main_local_trial'
    local_logs.mkdir(parents=True, exist_ok=True)
    os.chmod(local_logs, 0o700)
    env = os.environ.copy()
    env.update({
        'CORE_IDENTITY_PASSWORD_PROVIDER':'postgres',
        'CORE_IDENTITY_PG_ENABLE_WRITES':'YES_LOCAL_ONLY',
        'CORE_IDENTITY_PG_HOST':HOST,
        'CORE_IDENTITY_PG_PORT':str(PGPORT),
        'CORE_IDENTITY_PG_DATABASE':TARGET,
        'CORE_IDENTITY_PG_USER':APP_ROLE,
        'CORE_IDENTITY_PG_PASSWORD':app_password,
        'CORE_IDENTITY_PG_MANAGEMENT_READ_PROVIDER':'postgres',
        'CORE_C1_GROUP_CANDIDATE':'DISABLED_LOCAL_READ_ONLY',
        'CORE_C1_GROUP_PG_DATABASE':TARGET,
        'CORE_IDENTITY_PG_RESET_ENABLED':'NO_LOCAL_MAIN',
        'CORE_IDENTITY_PG_CHANGE_PASSWORD_ENABLED':'NO_LOCAL_MAIN',
        'CORE_DEV_API_TARGET':f'http://{HOST}:{FLASKPORT}',
        'PYTHONUNBUFFERED':'1',
        'PYTHONDONTWRITEBYTECODE':'1',
    })
    processes = []
    try:
        with (local_logs/'backend.log').open('w') as out:
            os.fchmod(out.fileno(), 0o600)
            backend_proc = subprocess.Popen([str(PYTHON), '-u', '-m', 'tests.run_c1_local_main_guarded'],
                          cwd=BACKEND, env=env, stdout=out, stderr=subprocess.STDOUT,
                          start_new_session=True)
        processes.append(backend_proc)
        with (local_logs/'vite.log').open('w') as out:
            os.fchmod(out.fileno(), 0o600)
            vite_proc = subprocess.Popen(['npm','run','dev','--','--host',HOST,
                            '--port',str(VITEPORT),'--strictPort'], cwd=FRONTEND, env=env,
                            stdout=out, stderr=subprocess.STDOUT, start_new_session=True)
        processes.append(vite_proc)
        ok = [
            wait_http(f'http://{HOST}:{FLASKPORT}/api/auth/login', {405}, backend_proc),
            wait_http(f'http://{HOST}:{VITEPORT}/', {200}, vite_proc),
            code(f'http://{HOST}:{VITEPORT}/voice-api/api/auth/login'),
            code(f'http://{HOST}:{FLASKPORT}/api/management/users?page=1&page_size=1&status=all'),
            code(f'http://{HOST}:{FLASKPORT}/api/management/groups?page=1&page_size=1&status=all'),
        ]
        if ok != [405,200,405,401,401]:
            stop(f'MAIN startup/guard failed: HTTP={ok}. Inspect {local_logs}/backend.log and vite.log. Only local processes stopped.')
        progress('PASS_C1_MAIN_LOCAL_HTTP_AND_PROXY')
        progress('PASS_C1_MAIN_MANAGEMENT_ANONYMOUS_GUARDS')
        progress('Browser: http://127.0.0.1:5173 — login ronald with the verified MAIN password.')
        progress('MAIN DB LOGIN creates a user_session and login_event; other writes fenced.')
        progress('Data Studio READ may still call the existing BEAM service; no full Data Studio migration claimed.')
        progress('Press Ctrl+C to stop local backend and frontend (Postgres Docker remains running).')
        while True:
            for p in processes:
                if p.poll() is not None:
                    stop('A local process exited: inspect MAIN trial backend.log and vite.log')
            time.sleep(1)
    finally:
        for p in reversed(processes):
            if p.poll() is None:
                try:
                    os.killpg(p.pid, signal.SIGTERM)
                except (OSError, ProcessLookupError):
                    pass
        for p in reversed(processes):
            try:
                p.wait(timeout=8)
            except subprocess.TimeoutExpired:
                if p.poll() is None:
                    os.killpg(p.pid, signal.SIGKILL)
                    p.wait()


def main():
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument('--start-local', action='store_true',
                    help='After strictly read-only checks, offer controlled local MAIN startup')
    args = ap.parse_args()
    if sys.platform != 'darwin':
        stop('This launcher is Mac-only, not a Docker app')
    if ROOT.name != 'CoreAnalyticsV2' or not BACKEND.is_dir() or not FRONTEND.is_dir():
        stop('Unexpected workspace; no changes')
    if not PYTHON.exists():
        stop('Missing local full environment; no changes')
    if args.start_local and (not port_free(FLASKPORT) or not port_free(VITEPORT)):
        stop('Port 5011 or 5173 occupied. Stop existing LOCAL trial with Ctrl+C first.')

    import psycopg  # loaded from the user's .venv-local-full
    from argon2 import PasswordHasher
    from argon2.exceptions import VerifyMismatchError, InvalidHashError, VerificationError

    progress('MAIN Identity readiness: READ-ONLY audit; NO migration/GRANT/user modifications.')
    superpass = getpass.getpass('Password PostgreSQL postgres di localhost:5433: ')
    if not superpass:
        stop('No database password provided')
    apppass = getpass.getpass('Password PostgreSQL role coreanalytics_app: ')
    if not apppass:
        stop('No app role password provided')
    userpass = getpass.getpass('Password login ronald yang ingin dipakai di database MAIN: ')
    if not userpass:
        stop('No user password provided')

    with connect(TARGET, 'postgres', superpass) as main_db, connect(SOURCE, 'postgres', superpass) as stage_db:
        if scalar(main_db, 'SELECT current_database()') != TARGET or scalar(stage_db, 'SELECT current_database()') != SOURCE:
            stop('Unexpected target/source DB connection')
        main_user, main_groups, main_menus = ronald_info(main_db)
        stage_user, stage_groups, stage_menus = ronald_info(stage_db)
        if main_user['user_id'] != stage_user['user_id']:
            stop('ronald user_id differs across databases. No changes.')
        password_format = str(main_user['password_hash'] or '').startswith('$argon2id$')
        password_matches = False
        if password_format:
            try:
                password_matches = bool(PasswordHasher().verify(main_user['password_hash'],userpass))
            except (VerifyMismatchError, InvalidHashError, VerificationError):
                password_matches = False
        # Intentionally never store/print the hash or plain-text password.
        active_admin = (bool(main_user['is_active']) and not bool(main_user['is_locked']) and
                        any(g['group_code']=='ADMIN' and g['is_active'] for g in main_groups))
        privilege_map = role_privileges(main_db)
        report = {
            'mode':'READ_ONLY_IDENTITY_MAIN_READINESS',
            'created_utc':datetime.now(timezone.utc).isoformat(),
            'main_database':TARGET,'staging_database':SOURCE,
            'main_user_count':scalar(main_db,'SELECT count(*) FROM ca_identity.user_account'),
            'staging_user_count':scalar(stage_db,'SELECT count(*) FROM ca_identity.user_account'),
            'ronald_id_equal':True,
            'main_ronald_active_unlocked_admin_group_active':active_admin,
            'main_ronald_password_argon2id':password_format,
            'main_ronald_password_matches_entered_value':password_matches,
            'main_effective_menus':sorted(main_menus),
            'staging_effective_menus':sorted(stage_menus),
            'missing_main_effective_menus':sorted(stage_menus-main_menus),
            'extra_main_effective_menus':sorted(main_menus-stage_menus),
            'app_role_privileges':privilege_map,
            'app_role_missing_privileges':sorted(k for k,v in privilege_map.items() if not v),
            'no_database_writes_performed':True,
            'no_password_hash_or_credentials_saved':True,
            'data_studio_write_fence_when_started':True,
        }
    # Independent app-role direct READ check on MAIN; never performs login or writes.
    if not report['app_role_missing_privileges']:
        try:
            with connect(TARGET, APP_ROLE, apppass) as app_db:
                row = app_db.execute('SELECT current_database() AS db, current_user AS role').fetchone()
                if row['db'] != TARGET or row['role'] != APP_ROLE:
                    stop('Unexpected app role or database')
                if scalar(app_db,"SELECT count(*) FROM ca_identity.user_account WHERE lower(username)='ronald'") != 1:
                    stop('App role cannot read ronald identity on MAIN')
            report['app_role_login_and_read_preflight'] = True
        except Exception:
            report['app_role_login_and_read_preflight'] = False
    else:
        report['app_role_login_and_read_preflight'] = False

    ready = all((report['main_ronald_active_unlocked_admin_group_active'],
                 report['main_ronald_password_argon2id'],
                 report['main_ronald_password_matches_entered_value'],
                 report['app_role_login_and_read_preflight'],
                 not report['app_role_missing_privileges']))
    report['ready_to_start_local_main'] = ready
    save_report(report)
    progress('READ_ONLY_MAIN_PREFLIGHT: ' + ('PASS' if ready else 'BLOCKED'))
    progress('RONALD MAIN password match: ' + ('PASS' if password_matches else 'FAIL'))
    progress('RONALD effective menu: MAIN=' + str(len(report['main_effective_menus'])) +
             ', STAGING=' + str(len(report['staging_effective_menus'])))
    progress('MENUS missing from MAIN: ' + (', '.join(report['missing_main_effective_menus']) or 'none'))
    progress('APP_ROLE missing privileges: ' + (', '.join(report['app_role_missing_privileges']) or 'none'))
    if not ready:
        progress('STOP: MAIN not ready. No changes. Supply only the main_readiness JSON (never DB backups/passwords).')
        return 2
    if not args.start_local:
        progress('PASS_C1_MAIN_READY_READ_ONLY; run with --start-local if you authorize login writes to MAIN.')
        return 0
    progress('WARNING: Main database has existing users/history. Browser login will INSERT session/login event and UPDATE login counters.')
    progress('WARNING: Existing MAIN menu assignments remain unchanged; no new ADMIN grants applied.')
    confirm = input('Type exactly START LOCAL MAIN IDENTITY to authorize local startup: ').strip()
    if confirm != 'START LOCAL MAIN IDENTITY':
        progress('Cancelled: no database writes performed.')
        return 1
    backup_main(superpass)
    # Remove secrets from this process's function scope as early as possible.
    del superpass, userpass
    progress('PASS_C1_MAIN_BACKUP_AND_READ_ONLY_GATE; starting local apps')
    launch(apppass)
    return 0


if __name__ == '__main__':
    os.umask(0o077)
    try:
        raise SystemExit(main())
    except KeyboardInterrupt:
        progress('Local trial stopped by user. Database/content unchanged by runner.')
        raise SystemExit(130)
    except Exception as exc:
        print('STOP_C1_MAIN_READINESS:', str(exc), file=sys.stderr, flush=True)
        raise SystemExit(2)
