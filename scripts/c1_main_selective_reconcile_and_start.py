#!/usr/bin/env python3
"""One-pass, explicitly authorized MAIN Identity selective reconcile + local startup.

This does NOT migrate users, groups or historical tables. It optionally rotates
ONLY ronald's MAIN password, adds ONLY three missing ADMIN menu permissions,
then starts the existing Mac-native Flask/Vite launcher. No application Docker.

Requires existing scripts/c1_main_identity_readiness_and_local_start.py.
"""
from __future__ import annotations

import getpass
import importlib.util
import json
import os
from pathlib import Path
import secrets
import socket
import sys
from datetime import datetime, timezone

ROOT = Path(__file__).resolve().parents[1]
BACKEND = ROOT / 'voice-auth-backend'
LAUNCHER = ROOT / 'scripts/c1_main_identity_readiness_and_local_start.py'
MAIN = 'coreanalytics'
STAGE = 'coreanalytics_c1_migration_test'
EXPECTED_MISSING = {('ADMIN','DATA_STUDIO'), ('ADMIN','FINANCIAL'), ('ADMIN','MANAGEMENT')}
DIR = Path.home() / 'CoreAnalyticsV2-private-backups/c1-coreanalytics-promotion'


def say(message):
    print(message, flush=True)


def stop(message):
    raise RuntimeError(message)


def load_existing_launcher():
    if not LAUNCHER.is_file():
        stop('Missing existing main launcher. Do not continue: ' + str(LAUNCHER))
    spec = importlib.util.spec_from_file_location('c1_existing_main_launcher', LAUNCHER)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    if (module.TARGET, module.SOURCE, module.APP_ROLE) != (MAIN, STAGE, 'coreanalytics_app'):
        stop('Existing launcher target/source/role unexpected')
    return module


def connect(db, pwd, *, writable=False):
    import psycopg
    from psycopg.rows import dict_row
    return psycopg.connect(host='127.0.0.1',port=5433,dbname=db,user='postgres',
         password=pwd,connect_timeout=8, row_factory=dict_row,
         options='-c statement_timeout=30000' + ('' if writable else ' -c default_transaction_read_only=on'),
         application_name='c1_main_targeted_reconciliation')


def get_ronald(conn):
    rows=conn.execute('''SELECT user_id, password_hash, is_active, is_locked
                           FROM ca_identity.user_account
                           WHERE lower(username)='ronald' ''').fetchall()
    if len(rows)!=1: stop('MAIN/STAGE must have exactly one ronald; no changes')
    return rows[0]


def menu_info(conn):
    rows=conn.execute('''SELECT g.group_code, g.group_id, g.is_active AS group_active,
                    m.menu_code, m.menu_id, m.is_active AS menu_active,
                    a.can_view, a.can_edit
                    FROM ca_identity.group_menu_access a
                    JOIN ca_identity.user_group g ON g.group_id=a.group_id
                    JOIN ca_identity.menu m ON m.menu_id=a.menu_id''').fetchall()
    result={}
    for r in rows:
        key=(r['group_code'],r['menu_code'])
        if key in result: stop(f'Duplicate grant key in {conn.info.dbname}: {key}')
        result[key]=r
    return result


def grant_insert_shape(conn):
    rows=conn.execute('''SELECT column_name,is_nullable,column_default,is_identity,is_generated
           FROM information_schema.columns
           WHERE table_schema='ca_identity' AND table_name='group_menu_access' ''').fetchall()
    required={'group_id','menu_id','can_view','can_edit'}
    cols={r['column_name'] for r in rows}
    if not required.issubset(cols):
        stop('MAIN group_menu_access schema is missing required columns')
    unsafe=[r['column_name'] for r in rows if r['column_name'] not in required
            and r['is_nullable']=='NO' and r['column_default'] is None
            and r['is_identity']!='YES' and r['is_generated']=='NEVER']
    if unsafe:
        stop('MAIN group_menu_access has mandatory extra columns: '+', '.join(unsafe))


def verify_password(stored,pwd,hasher):
    from argon2.exceptions import VerifyMismatchError,InvalidHashError,VerificationError
    if not (isinstance(stored,str) and stored.startswith('$argon2id$')):
        return False
    try:
        return bool(hasher.verify(stored,pwd))
    except (VerifyMismatchError,InvalidHashError,VerificationError):
        return False


def check_other_clients(conn, *, allow_pids=()):
    entries=conn.execute('''SELECT pid, coalesce(application_name,'') AS app,
                       coalesce(state,'') AS state, usename
                       FROM pg_stat_activity
                       WHERE datname=current_database() AND pid<>pg_backend_pid()''').fetchall()
    unsafe=[(r['app'][:65],r['state']) for r in entries
            if r['pid'] not in allow_pids
            and not (r['app'].startswith('pgAdmin 4') and r['state']=='idle')]
    if unsafe:
        stop('MAIN has other database connections: '+json.dumps(unsafe)+'. Stop/deconflict these before changes; do not terminate DB sessions automatically.')


def save_report(data):
    DIR.mkdir(mode=0o700,parents=True,exist_ok=True)
    os.chmod(DIR,0o700)
    path=DIR/('main_selective_reconcile_'+datetime.now(timezone.utc).strftime('%Y%m%dT%H%M%SZ')+'_'+secrets.token_hex(3)+'.json')
    with path.open('x',encoding='utf-8') as f:
        os.fchmod(f.fileno(),0o600)
        json.dump(data,f,indent=2)
        f.write('\n')
    say('REPORT: '+str(path))
    return path


def main():
    if sys.platform!='darwin' or ROOT.name!='CoreAnalyticsV2':
        stop('Run only inside Mac workspace ~/CoreAnalyticsV2')
    if not (BACKEND/'.venv-local-full/bin/python').is_file():
        stop('Missing verified local Python venv')
    m=load_existing_launcher()
    if not m.port_free(5011) or not m.port_free(5173):
        stop('Port 5011 or 5173 occupied. Stop only existing local Vite/Flask processes.')
    from argon2 import PasswordHasher
    say('C1 SELECTIVE MAIN reconciliation. No bulk import, no overwrite of other users/history.')
    pgpwd=getpass.getpass('Password PostgreSQL postgres di localhost:5433: ')
    apppwd=getpass.getpass('Password PostgreSQL coreanalytics_app: ')
    ronpwd=getpass.getpass('Password ronald yang ingin dipakai di MAIN (tidak disimpan): ')
    if not pgpwd or not apppwd or not ronpwd: stop('Required credential missing')
    hasher=PasswordHasher()
    with connect(STAGE,pgpwd) as s, connect(MAIN,pgpwd) as t:
        if s.info.dbname!=STAGE or t.info.dbname!=MAIN: stop('Wrong databases')
        sr=get_ronald(s); mr=get_ronald(t)
        if sr['user_id']!=mr['user_id']:
            stop('Ronald user IDs differ; no changes')
        if not (sr['is_active'] and not sr['is_locked'] and mr['is_active'] and not mr['is_locked']):
            stop('Ronald inactive or locked in STAGE/MAIN')
        stage_verified=verify_password(sr['password_hash'],ronpwd,hasher)
        main_verified=verify_password(mr['password_hash'],ronpwd,hasher)
        if not (stage_verified or main_verified):
            stop('Entered password matches neither STAGING nor MAIN. No password changes or failed-login writes.')
        rotate_password=not main_verified
        if rotate_password and not stage_verified:
            stop('Password not verified against STAGING; cannot rotate MAIN')
        _, stage_groups, stage_menus=m.ronald_info(s)
        _, main_groups, main_menus=m.ronald_info(t)
        if not (any(g['group_code']=='ADMIN' and g['is_active'] for g in stage_groups) and
                any(g['group_code']=='ADMIN' and g['is_active'] for g in main_groups)):
            stop('Admin group not active for ronald on MAIN or STAGING')
        source=menu_info(s); dest=menu_info(t)
        extra=set(dest)-set(source)
        missing=set(source)-set(dest)
        if extra or not missing.issubset(EXPECTED_MISSING):
            stop('Grant difference no longer matches audited changes; run read-only diff again. '+
                 f'MAIN-only={sorted(extra)}; unexpected STAGE-only={sorted(missing-EXPECTED_MISSING)}')
        for key in missing:
            r=source[key]
            if not (r['group_active'] and r['menu_active'] and r['can_view']):
                stop('Unexpected inactive/hidden missing permission: '+str(key))
            other=t.execute('''SELECT g.group_id,m.menu_id,g.is_active AS group_active,m.is_active AS menu_active
                              FROM ca_identity.user_group g CROSS JOIN ca_identity.menu m
                              WHERE g.group_code=%s AND m.menu_code=%s''', key).fetchall()
            if len(other)!=1 or other[0]['group_id']!=r['group_id'] or other[0]['menu_id']!=r['menu_id']:
                stop('Group/menu ID collision or missing MAIN group/menu for '+str(key))
            if not other[0]['group_active'] or not other[0]['menu_active']:
                stop('MAIN menu or group inactive for '+str(key))
        grant_insert_shape(t)
        check_other_clients(t)
        priv=m.role_privileges(t)
        missing_priv=[k for k,v in priv.items() if not v]
        if missing_priv: stop('APP_ROLE privileges missing: '+str(missing_priv))
        with m.connect(MAIN,m.APP_ROLE,apppwd) as app:
            if m.scalar(app,'SELECT current_database()')!=MAIN:
                stop('APP_ROLE does not connect to MAIN')
        report={'mode':'PREPARED_NO_WRITES','main':MAIN,'stage':STAGE,
            'ronald_password_verified_on_main':main_verified,
            'ronald_password_verified_on_staging':stage_verified,
            'password_rotation_required':rotate_password,
            'menus_main_before':len(main_menus),'menus_staging':len(stage_menus),
            'admin_grants_to_add':[{'group':g,'menu':mn,'can_view':bool(source[(g,mn)]['can_view']),
                                      'can_edit':bool(source[(g,mn)]['can_edit'])}
                                  for g,mn in sorted(missing)],
            'other_users_to_change':0,
            'other_tables_to_replace':0,
            'shared_grants_to_overwrite':0,
            'database_backup_required':True,
            'no_changes_yet':True}
        save_report(report)
        say('MAIN password supplied matches: '+('MAIN' if main_verified else 'STAGING only'))
        say('Missing ADMIN grants (MAIN): '+(', '.join(x[1] for x in sorted(missing)) or 'none'))
        say('One previously identified shared-permission difference is left UNCHANGED.')
        if rotate_password:
            say('WARNING: Replacing MAIN ronald password will revoke ALL existing MAIN sessions belonging to ronald.')
            if input('Ketik tepat REPLACE RONALD MAIN PASSWORD untuk menyetujui: ').strip()!='REPLACE RONALD MAIN PASSWORD':
                say('CANCELLED. No DB writes.'); return 1
        if missing:
            if input('Ketik tepat ADD ADMIN MENU GRANTS untuk menambah grant yang hilang: ').strip()!='ADD ADMIN MENU GRANTS':
                say('CANCELLED. No DB writes.'); return 1
        if not rotate_password and not missing:
            say('No Identity reconciliation changes required.')
        else:
            say('MAIN Identity is already populated and may be used by other clients. Backup precedes all writes.')
        if input('Ketik tepat APPLY TARGETED MAIN CHANGES untuk backup, apply, dan start lokal: ').strip()!='APPLY TARGETED MAIN CHANGES':
            say('CANCELLED. No DB writes.'); return 1
        # Backup MUST succeed before opening any write transaction.
        m.backup_main(pgpwd)
        if rotate_password or missing:
            with connect(MAIN,pgpwd,writable=True) as w:
                w.execute("SET LOCAL lock_timeout='5000ms'")
                w.execute('SELECT pg_advisory_xact_lock(15411, 201126)')
                check_other_clients(w, allow_pids=(t.info.backend_pid,))
                now=w.execute('''SELECT user_id,password_hash,is_active,is_locked
                                  FROM ca_identity.user_account WHERE lower(username)='ronald' FOR UPDATE''').fetchall()
                if len(now)!=1 or now[0]['user_id']!=mr['user_id'] or now[0]['password_hash']!=mr['password_hash']:
                    stop('MAIN ronald changed since preflight. Transaction rolled back.')
                if not now[0]['is_active'] or now[0]['is_locked']:
                    stop('MAIN ronald not active/unlocked. Transaction rolled back.')
                live_grants=menu_info(w)
                if (set(source)-set(live_grants))!=missing or (set(live_grants)-set(source))!=extra:
                    stop('MAIN grant set changed since preflight. Transaction rolled back.')
                if rotate_password:
                    new_hash=hasher.hash(ronpwd)
                    r=w.execute('''UPDATE ca_identity.user_account
                            SET password_hash=%s,failed_login_count=0,
                                last_failed_login_at=NULL,
                                updated_at=(clock_timestamp() AT TIME ZONE 'Asia/Jakarta')
                            WHERE user_id=%s AND password_hash=%s AND is_active AND NOT is_locked
                            RETURNING user_id''',(new_hash,mr['user_id'],mr['password_hash'])).fetchone()
                    if r is None: stop('MAIN password compare-and-swap failed. Transaction rolled back.')
                    w.execute('''UPDATE ca_identity.user_session
                           SET revoked_at=(clock_timestamp() AT TIME ZONE 'Asia/Jakarta'),
                               revoked_reason='PASSWORD_CHANGED'
                           WHERE user_id=%s AND revoked_at IS NULL''',(mr['user_id'],))
                for key in sorted(missing):
                    r=source[key]
                    w.execute('''INSERT INTO ca_identity.group_menu_access
                             (group_id,menu_id,can_view,can_edit)
                             VALUES (%s,%s,%s,%s)''',
                          (r['group_id'],r['menu_id'],r['can_view'],r['can_edit']))
                # context manager commits atomically; errors roll back both password and grants.
        with connect(MAIN,pgpwd) as verify:
            verified_user=get_ronald(verify)
            if not verify_password(verified_user['password_hash'],ronpwd,hasher):
                stop('POSTCHECK password mismatch; local startup blocked. Backup retained.')
            _,groups,menus=m.ronald_info(verify)
            if not all(x in menus for x in stage_menus):
                stop('POSTCHECK effective menus not equal staging; local startup blocked. Backup retained.')
            if not any(g['group_code']=='ADMIN' and g['is_active'] for g in groups):
                stop('POSTCHECK ADMIN inactive; local startup blocked.')
        report.update({'mode':'APPLIED_VERIFIED','no_changes_yet':False,
                       'main_password_verified_after':True,
                       'main_effective_menus_after':len(menus),
                       'database_writes':bool(rotate_password or missing)})
        save_report(report)
        say('PASS_C1_MAIN_TARGETED_RECONCILIATION')
        say('PASS_C1_MAIN_RONALD_PASSWORD_AND_ADMIN_MENU_POSTCHECK')
    # Start the existing Mac-native launcher; respects its write fence, no app Docker.
    del pgpwd,ronpwd
    m.launch(apppwd)
    return 0


if __name__=='__main__':
    os.umask(0o077)
    try:
        raise SystemExit(main())
    except KeyboardInterrupt:
        say('Stopped local trial. PostgreSQL container unchanged.')
        raise SystemExit(130)
    except Exception as e:
        say(f'STOP_C1_MAIN_SELECTIVE: {type(e).__name__}: {e}')
        raise SystemExit(2)
