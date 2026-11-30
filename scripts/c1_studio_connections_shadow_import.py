#!/usr/bin/env python3
"""C1 Data Studio Connections BEAM -> PostgreSQL shadow import (MAIN, non-live).

Only an actor-visible catalog is copied; BEAM remains authoritative. Source
secrets never enter PG, logs, reports, or filesystem. The importer NEVER enables
app role access, execution, or any Data Studio provider. All imported
connections are inactive and REKEY_REQUIRED. Uses the already-approved
ca_studio foundation and requires explicit operator consent plus full backup.
"""
from __future__ import annotations

import argparse
import datetime as dt
import getpass
import hashlib
import json
import os
import secrets
import subprocess
import sys
import uuid
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
BACKEND = ROOT / 'voice-auth-backend'
REPORT_DIR = Path.home() / 'CoreAnalyticsV2-private-backups' / 'c1-studio-native-connections'
HOST, PORT, DB, PGUSER = '127.0.0.1', 5433, 'coreanalytics', 'postgres'
EXPECTED_TABLES = frozenset({
    'migration_control', 'object_catalog', 'object_owner', 'object_share',
    'object_admin_group', 'connection_metadata', 'connection_vault',
    'object_document', 'job_run', 'scheduler_state', 'row_access_policy',
    'import_checkpoint', 'change_audit',
})
CONFIRM = 'IMPORT CONNECTIONS SHADOW MAIN'


class Stop(RuntimeError):
    pass


def say(message):
    print(message, flush=True)


def fail(code):
    raise Stop(code)


def guid(value, what):
    try:
        return str(uuid.UUID(str(value)))
    except (ValueError, TypeError, AttributeError):
        fail('INVALID_UUID_' + what)


def parse_timestamp(value, what):
    if value is None or value == '':
        return None
    if not isinstance(value, str) or len(value) > 40:
        fail('INVALID_TIMESTAMP_' + what)
    try:
        parsed = dt.datetime.fromisoformat(value.strip().replace('Z', '+00:00'))
        if parsed.tzinfo is None:
            # Historical BEAM datetime may be UTC-naive; do not guess timezone.
            return None
        return parsed
    except ValueError:
        fail('INVALID_TIMESTAMP_' + what)


def bool_val(value, what, default=None):
    if value is None and default is not None:
        return default
    if type(value) is bool:
        return value
    if type(value) is int and value in (0, 1):
        return bool(value)
    fail('INVALID_BOOLEAN_' + what)


def string(value, what, length, *, empty=False):
    if value is None and empty:
        return None
    if not isinstance(value, str) or len(value) > length or (not empty and not value.strip()):
        fail('INVALID_TEXT_' + what)
    return value


def make_connection(row, access, known_users, known_groups):
    """Strict allowlist. Never retain BEAM encrypted/plaintext secrets."""
    if not isinstance(row, dict) or not isinstance(access, dict):
        fail('INVALID_CONNECTION_SOURCE_RECORD')
    cid = guid(row.get('connection_id'), 'CONNECTION')
    owner = guid(access.get('owner_user_id'), 'OWNER')
    if type(access.get('is_admin')) is not bool or not access['is_admin']:
        fail('SOURCE_ADMIN_SCOPE_NOT_VERIFIED')
    if owner not in known_users:
        fail('OWNER_NOT_IN_MAIN_IDENTITY')
    raw_type = str(row.get('connection_type') or '').upper()
    if raw_type not in {'SQLSERVER', 'POSTGRESQL', 'TYPESENSE'}:
        fail('UNSUPPORTED_CONNECTION_TYPE')
    port = row.get('server_port')
    if type(port) is not int or not 1 <= port <= 65535:
        fail('INVALID_SERVER_PORT')
    timeout = row.get('connection_timeout_seconds', 10)
    if type(timeout) is not int or not 1 <= timeout <= 60:
        fail('INVALID_CONNECTION_TIMEOUT')
    created_by_raw = row.get('created_by')
    created_by = guid(created_by_raw, 'CREATED_BY') if created_by_raw else None
    if created_by and created_by not in known_users:
        fail('CREATOR_NOT_IN_MAIN_IDENTITY')
    if 'is_active' in row:
        was_active = bool_val(row['is_active'], 'ACTIVE')
    else:
        was_active = False
    shares = access.get('shares')
    if not isinstance(shares, list):
        fail('INCOMPLETE_OWNERSHIP_SHARES')
    grants = []
    seen = set()
    for s in shares:
        if not isinstance(s, dict):
            fail('INVALID_SHARE_SOURCE')
        principal_type = str(s.get('principal_type') or '').upper()
        role = str(s.get('access_role') or '').upper()
        if principal_type not in {'USER', 'GROUP'} or role not in {'VIEWER', 'EDITOR'}:
            fail('INVALID_SHARE_ROLE')
        principal_id = guid(s.get('principal_id'), 'PRINCIPAL')
        if principal_id not in (known_users if principal_type == 'USER' else known_groups):
            fail('SHARE_PRINCIPAL_NOT_IN_MAIN')
        key = (principal_type, principal_id)
        if key in seen:
            fail('DUPLICATE_SOURCE_SHARE')
        seen.add(key)
        granted = s.get('granted_by_user_id') or s.get('granted_by')
        granted_by = guid(granted, 'GRANTED_BY') if granted else None
        if granted_by and granted_by not in known_users:
            fail('SHARE_GRANTER_NOT_IN_MAIN')
        grants.append({'principal_type': principal_type, 'principal_id': principal_id,
                       'access_role': role, 'granted_by': granted_by})
    grants.sort(key=lambda s: (s['principal_type'], s['principal_id']))
    login = row.get('login_username')
    auth_type = row.get('auth_type')
    out = {
        'connection_id': cid,
        'connection_name': string(row.get('connection_name'), 'NAME', 150),
        'connector_type': raw_type.lower(),
        'server_host': string(row.get('server_host'), 'HOST', 255),
        'server_port': port,
        'database_name': string(row.get('database_name'), 'DATABASE', 128),
        'login_username': string(login, 'LOGIN', 255, empty=True),
        'auth_type': string(auth_type, 'AUTH', 32, empty=True),
        'encrypt_transport': bool_val(row.get('encrypt_transport'), 'ENCRYPT', default=True),
        'trust_server_certificate': bool_val(row.get('trust_server_certificate'), 'TRUST', default=False),
        'connection_timeout_seconds': timeout,
        'created_at': parse_timestamp(row.get('created_at'), 'CREATED_AT'),
        'updated_at': parse_timestamp(row.get('updated_at'), 'UPDATED_AT'),
        'created_by': created_by,
        'owner_user_id': owner,
        'source_was_active': was_active,
        'shares': grants,
    }
    return out


def safe_fingerprint(items):
    """Hash non-secret, allowlisted data only; no catalog exported to file."""
    def jsonable(v):
        if isinstance(v, dt.datetime):
            return v.isoformat()
        if isinstance(v, dict):
            return {k: jsonable(val) for k, val in v.items()}
        if isinstance(v, list):
            return [jsonable(val) for val in v]
        return v
    payload = json.dumps(jsonable(items), sort_keys=True, separators=(',', ':'), ensure_ascii=True)
    if any(keyword in payload.lower() for keyword in ('encrypted_password', 'password_base64', 'ciphertext', 'api_key_secret')):
        fail('FORBIDDEN_FIELD_IN_MANIFEST')
    return hashlib.sha256(payload.encode('utf-8')).hexdigest()


def pg_connect(password, *, read_only=True):
    import psycopg
    from psycopg.rows import dict_row
    return psycopg.connect(
        host=HOST, port=PORT, dbname=DB, user=PGUSER,
        password=password, connect_timeout=8, row_factory=dict_row,
        application_name='c1_studio_connection_shadow_import',
        options='-c statement_timeout=20000' + (' -c default_transaction_read_only=on' if read_only else ''),
    )


def scalar(conn, sql, params=None):
    r = conn.execute(sql, params).fetchone() if params is not None else conn.execute(sql).fetchone()
    return next(iter(r.values()))


def preflight(conn):
    if scalar(conn, 'select current_database()') != DB:
        fail('WRONG_DATABASE')
    tables = {r['tablename'] for r in conn.execute(
        "SELECT tablename FROM pg_tables WHERE schemaname='ca_studio'").fetchall()}
    if tables != EXPECTED_TABLES:
        fail('FOUNDATION_SCHEMA_13_TABLES_MISMATCH')
    if scalar(conn, "SELECT status FROM ca_studio.migration_control WHERE component='c1_studio_native'") != 'PREPARED':
        fail('MIGRATION_MARKER_NOT_PREPARED')
    if int(scalar(conn, "SELECT count(*) FROM ca_identity.user_account")) < 1:
        fail('MAIN_IDENTITY_EMPTY')
    has_priv = conn.execute("""SELECT
        has_table_privilege('coreanalytics_app','ca_studio.object_catalog','SELECT') AS catalog,
        has_table_privilege('coreanalytics_app','ca_studio.connection_metadata','SELECT') AS metadata,
        has_table_privilege('coreanalytics_app','ca_studio.connection_vault','SELECT') AS vault,
        has_table_privilege('coreanalytics_app','ca_studio.object_catalog','INSERT') AS insert_access
    """).fetchone()
    if any(has_priv.values()):
        fail('APP_ROLE_NO_LONGER_FAIL_CLOSED')
    for table in ('object_catalog', 'object_owner', 'object_share', 'object_admin_group',
                  'connection_metadata', 'connection_vault', 'import_checkpoint'):
        if int(scalar(conn, f'SELECT count(*) FROM ca_studio.{table}')) != 0:
            fail('CONNECTION_SHADOW_TABLE_NOT_EMPTY_' + table.upper())
    rows = conn.execute("""SELECT user_id::text AS id, username, is_active, is_locked
        FROM ca_identity.user_account WHERE lower(username)='ronald'""").fetchall()
    if len(rows) != 1 or not rows[0]['is_active'] or rows[0]['is_locked']:
        fail('RONALD_NOT_ACTIVE_IN_MAIN')
    actor = rows[0]['id']
    menu = scalar(conn, """SELECT EXISTS (
        SELECT 1 FROM ca_identity.user_group_member m
        JOIN ca_identity.user_group g ON g.group_id=m.group_id AND g.is_active
        JOIN ca_identity.group_menu_access a ON a.group_id=g.group_id AND a.can_view
        JOIN ca_identity.menu z ON z.menu_id=a.menu_id AND z.is_active
        WHERE m.user_id=%s::uuid AND z.menu_code='DATA_STUDIO')""", (actor,))
    if not menu:
        fail('ACTOR_DATA_STUDIO_MENU_MISSING')
    admin_rows = conn.execute("""SELECT g.group_id::text AS group_id
        FROM ca_identity.user_group g
        JOIN ca_identity.user_group_member gm ON gm.group_id=g.group_id
        WHERE g.group_code='ADMIN' AND g.is_active AND gm.user_id=%s::uuid""", (actor,)).fetchall()
    if len(admin_rows) != 1:
        fail('ACTOR_NOT_UNIQUELY_IN_ACTIVE_ADMIN_GROUP')
    users = {r['id'] for r in conn.execute(
        'SELECT user_id::text AS id FROM ca_identity.user_account').fetchall()}
    groups = {r['id'] for r in conn.execute(
        'SELECT group_id::text AS id FROM ca_identity.user_group').fetchall()}
    return actor, admin_rows[0]['group_id'], users, groups




def _safe_source_token(value):
    """Only small symbolic source codes. Never expose server prose, SQL, or secrets."""
    import re
    if not isinstance(value, str) or not re.fullmatch(r'[A-Z][A-Z0-9_]{0,63}', value):
        return 'UNSPECIFIED'
    if any(x in value for x in ('PASSWORD', 'SECRET', 'TOKEN', 'KEY', 'CREDENTIAL', 'BEARER')):
        return 'SUPPRESSED'
    allowed = {
        'MODE_NOT_SUPPORTED', 'UNSUPPORTED_MODE', 'STUDIO_CONNECTION_NOT_FOUND',
        'STUDIO_CONNECTION_GATEWAY_UNSUPPORTED', 'STUDIO_CONNECTION_METADATA_DENIED',
        'OBJECT_ACCESS_DENIED', 'OBJECT_ACCESS_GATEWAY_DISABLED',
        'OBJECT_NOT_REGISTERED', 'INTEGRATION_ACTOR_INVALID',
        'INTEGRATION_CONNECTION_DENIED', 'STUDIO_CONNECTION_SCHEMA_MISMATCH',
        'METADATA_UNAVAILABLE', 'UNAUTHORIZED', 'FORBIDDEN',
        'BEAM_RESPONSE_INVALID', 'ACCESS_DENIED',
    }
    return value if value in allowed else 'UNRECOGNIZED'


def _source_error_category(value):
    """Classify error details in memory; never print raw response/error strings."""
    if not isinstance(value, str):
        return 'UNCLASSIFIED'
    s = value.lower()
    if 'mode_not_supported' in s or 'unsupported_mode' in s or 'unknown mode' in s:
        return 'MODE_UNSUPPORTED'
    if 'stored procedure' in s and ('not find' in s or 'not exist' in s):
        return 'MISSING_SOURCE_PROCEDURE'
    if 'invalid object name' in s or 'invalid column name' in s:
        return 'SOURCE_SQL_SCHEMA_MISMATCH'
    if 'execute permission was denied' in s or 'permission denied' in s:
        return 'SOURCE_SQL_PERMISSION_DENIED'
    if 'unauthorized' in s or 'access denied' in s or 'forbidden' in s:
        return 'SOURCE_ACCESS_DENIED'
    if 'timeout' in s or 'timed out' in s:
        return 'SOURCE_TIMEOUT'
    if 'connection refused' in s or 'name resolution' in s:
        return 'SOURCE_CONNECTIVITY'
    if 'login failed' in s:
        return 'SOURCE_LOGIN_FAILED'
    return 'UNCLASSIFIED'


def _source_response_diagnostic(status, payload):
    """Summarize envelope, not its rows. Code is emitted only under strict allowlist."""
    out = ['HTTP_' + str(status)]
    if not isinstance(payload, dict):
        return out + ['ENVELOPE_NOT_OBJECT']
    if payload.get('success') is False:
        out.append('TOP_LEVEL_FAILURE')
    body = payload.get('data')
    if isinstance(body, list):
        out.append('DATA_LIST_' + ('EMPTY' if not body else 'NONEMPTY'))
        inner = body[0] if body and isinstance(body[0], dict) else {}
    elif isinstance(body, dict):
        out.append('DATA_OBJECT')
        inner = body
    elif body is None:
        out.append('NO_DATA_FIELD')
        inner = payload
    else:
        out.append('DATA_OTHER_TYPE')
        inner = payload
    if isinstance(inner, dict) and inner.get('success') is False:
        out.append('ROW_FAILURE')
    for candidate in (inner, payload):
        if not isinstance(candidate, dict):
            continue
        code = _safe_source_token(candidate.get('code'))
        if code not in {'UNSPECIFIED', 'SUPPRESSED', 'UNRECOGNIZED'}:
            out.append('CODE_' + code)
            break
    # Derive bounded categories without outputting message strings.
    for candidate in (inner, payload):
        if not isinstance(candidate, dict):
            continue
        category = next((_source_error_category(candidate.get(key)) for key in ('message', 'error', 'error_message', 'code')
                         if _source_error_category(candidate.get(key)) != 'UNCLASSIFIED'), None)
        if category:
            out.append('CATEGORY_' + category)
            break
    return out


def _beam_list_diagnostic(actor, reason):
    """One secondary BEAM READ-only request to identify failure type.

    Follows exactly the request envelope used by CoreApiClient._post_mode
    (Mode + JSON-serialized Payload); uses its existing authenticated session.
    Never logs URL, headers, raw response, connection rows or exception prose.
    """
    from app.clients.core_api_client import CoreApiClient
    info = ['CLIENT_' + _source_error_category(str(reason))]
    try:
        client = CoreApiClient()
        envelope = {'Mode': 'CoreStudioConnectionList',
                    'Payload': json.dumps({'UserID': actor}, ensure_ascii=True, separators=(',', ':'))}
        r = client.session.post(client.url, json=envelope, timeout=client.timeout)
        status = r.status_code
        try:
            payload = r.json()
        except (ValueError, TypeError):
            info += ['HTTP_' + str(status), 'RESPONSE_NOT_JSON']
        else:
            info += _source_response_diagnostic(status, payload)
    except Exception as exc:
        # Only class name, never exception message, URL or headers.
        info += ['PROBE_EXCEPTION_' + type(exc).__name__]
    say('BEAM READ DIAGNOSTIC (safe codes only): ' + ' | '.join(info))
    say('Source credentials, hostnames, connection details and raw BEAM responses were not printed.')


def _known_ownership_error(exc):
    """Allowlist only codes written by our Ownership boundary; never expose raw exception."""
    allowed = frozenset({
        'BEAM_OWNERSHIP_UNAVAILABLE', 'BEAM_OWNERSHIP_OPERATION_FAILED',
        'BEAM_RESPONSE_INVALID', 'OBJECT_NOT_REGISTERED',
        'OBJECT_ACCESS_DENIED', 'OBJECT_ACCESS_OPERATION_DENIED',
        'OBJECT_ACCESS_ACTOR_INACTIVE', 'OBJECT_ACCESS_GATEWAY_DISABLED',
        'BEAM_OWNERSHIP_DISABLED', 'BEAM_OWNERSHIP_HMAC_KEY_NOT_CONFIGURED',
        'OBJECT_ACCESS_PROVIDER_INVALID', 'PG_OWNERSHIP_WRITE_DISABLED',
        'PG_OWNERSHIP_READ_DISABLED', 'OWNER_REQUIRED', 'INVALID_UUID',
        'INVALID_OBJECT_TYPE', 'ACTION_NOT_ENABLED',
    })
    from app.services.studio_object_access import AccessError
    if not isinstance(exc, AccessError):
        return 'UNKNOWN_EXCEPTION_TYPE'
    value = str(exc)
    return value if value in allowed else 'SUPPRESSED'


def _beam_ownership_diagnostic(actor, connection_id):
    """One extra signed BEAM GET. Only prints HTTP status and safe envelope codes.

    A fresh signed nonce is used, no replay, no credentials or raw response logged.
    No database write and no BEAM mutation mode is requested by the importer.
    """
    from app.services.studio_object_access import _envelope
    from app.clients.core_api_client import CoreApiClient
    info = []
    try:
        payload = _envelope({'ActorUserID': actor, 'Action': 'GET',
                             'ObjectType': 'CONNECTION', 'ObjectID': connection_id})
        client = CoreApiClient()
        response = client.session.post(
            client.url, json={'Mode': 'CoreStudioObjectAccess',
                              'Payload': json.dumps(payload, ensure_ascii=True, separators=(',', ':'))},
            timeout=client.timeout,
        )
        status = response.status_code
        try:
            envelope = response.json()
        except (TypeError, ValueError):
            info = ['HTTP_' + str(status), 'RESPONSE_NOT_JSON']
        else:
            info = _source_response_diagnostic(status, envelope)
    except Exception as exc:
        info = ['PROBE_EXCEPTION_' + type(exc).__name__]
    say('BEAM OWNERSHIP GET DIAGNOSTIC (safe codes only): ' + ' | '.join(info))
    say('No connection IDs, BEAM URL, HMAC, raw response or credential data printed.')


def import_source(actor, known_users, known_groups):
    """Use EXISTING BEAM read APIs, never BEAM mutation modes."""
    try:
        from dotenv import load_dotenv
        load_dotenv(BACKEND / '.env', override=False)
    except ImportError:
        pass
    if os.getenv('STUDIO_OBJECT_ACCESS_BEAM_ENABLED', 'false').strip().lower() != 'true':
        fail('BEAM_OWNERSHIP_READ_DISABLED_IN_ENV')
    if len(os.getenv('STUDIO_OBJECT_ACCESS_BEAM_HMAC_KEY_HEX', '')) != 64:
        fail('BEAM_OWNERSHIP_SIGNING_KEY_NOT_CONFIGURED')
    provider = os.getenv('STUDIO_OBJECT_ACCESS_PROVIDER', 'beam').strip().lower()
    if provider != 'beam':
        fail('OWNERSHIP_PROVIDER_NOT_BEAM_DO_NOT_CHANGE_ENV_BLINDLY')
    sys.path.insert(0, str(BACKEND))
    from app.clients.core_api_client import core_api
    from app.services.studio_connections import _rows
    from app.services.studio_object_access import execute, AccessError
    # Some client methods may return a BEAM success error envelope; verify before parsing.
    try:
        # Legacy Core API client has debug print paths. Do not print source metadata.
        from contextlib import redirect_stdout, redirect_stderr
        with open(os.devnull, 'w', encoding='utf-8') as silent, redirect_stdout(silent), redirect_stderr(silent):
            response = core_api.list_studio_connections(user_id=actor)
    except Exception as exc:
        if type(exc).__name__ == 'CoreApiError':
            _beam_list_diagnostic(actor, exc)
            fail('BEAM_CONNECTION_LIST_GATEWAY_FAILED_NO_IMPORT')
        raise
    if not isinstance(response, dict) or response.get('success') is False:
        fail('BEAM_CONNECTION_LIST_UNAVAILABLE')
    source_rows = _rows(response)
    if not isinstance(source_rows, list):
        fail('BEAM_SOURCE_LIST_INVALID')
    if not source_rows:
        fail('BEAM_SOURCE_ZERO_CONNECTIONS_REVIEW_REQUIRED')
    if len(source_rows) > 20000:
        fail('BEAM_SOURCE_CATALOG_UNEXPECTED_SIZE')
    say('PASS_C1_BEAM_CONNECTION_LIST_RECEIVED: count=' + str(len(source_rows)))
    say('Verifying signed Ownership GET for each source Connection (fail-closed)...')
    items, seen_ids = [], set()
    for row in source_rows:
        if not isinstance(row, dict):
            fail('BEAM_SOURCE_ROW_NOT_OBJECT')
        cid = guid(row.get('connection_id'), 'SOURCE_CONNECTION')
        if cid in seen_ids:
            fail('BEAM_SOURCE_DUPLICATE_CONNECTION_ID')
        seen_ids.add(cid)
        try:
            info = execute(actor, 'GET', 'CONNECTION', cid)
        except AccessError as exc:
            error_code = _known_ownership_error(exc)
            http_status = getattr(exc, 'status', None)
            status_code = str(http_status) if type(http_status) is int and 100 <= http_status <= 599 else 'UNKNOWN'
            say('BEAM OWNERSHIP ACCESS DIAGNOSTIC (safe codes only): ' +
                'checked=' + str(len(items)) + '/' + str(len(source_rows)) +
                ' | access_status=' + status_code + ' | code=' + error_code)
            if error_code in {'BEAM_OWNERSHIP_UNAVAILABLE',
                              'BEAM_OWNERSHIP_OPERATION_FAILED', 'BEAM_RESPONSE_INVALID'}:
                _beam_ownership_diagnostic(actor, cid)
            fail('BEAM_OWNERSHIP_GET_FAILED_NO_IMPORT')
        record = make_connection(row, info, known_users, known_groups)
        items.append(record)
    items.sort(key=lambda item: item['connection_id'])
    return items


def create_private_folder():
    REPORT_DIR.mkdir(parents=True, exist_ok=True, mode=0o700)
    os.chmod(REPORT_DIR, 0o700)


def report(data):
    create_private_folder()
    name = REPORT_DIR / ('connections_shadow_' + dt.datetime.now(dt.timezone.utc).strftime('%Y%m%dT%H%M%SZ') +
                         '_' + secrets.token_hex(3) + '.json')
    with name.open('x', encoding='utf-8') as f:
        os.fchmod(f.fileno(), 0o600)
        json.dump(data, f, indent=2)
        f.write('\n')
    say('REPORT: ' + str(name))


def backup_main(password):
    """Same authenticated pg_dump method as successful C1 MAIN backup."""
    create_private_folder()
    check = subprocess.run(['docker', 'inspect', 'postgres-db'],
                           stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, check=False)
    if check.returncode != 0:
        fail('POSTGRES_DOCKER_CONTAINER_UNAVAILABLE')
    dest = REPORT_DIR / ('coreanalytics_before_connections_shadow_' +
                         dt.datetime.now(dt.timezone.utc).strftime('%Y%m%dT%H%M%SZ') + '_' +
                         secrets.token_hex(3) + '.dump')
    shell = ('IFS= read -r PGPASSWORD; export PGPASSWORD; exec pg_dump '
             '-h 127.0.0.1 -p 5432 -U postgres -d coreanalytics --format=custom')
    try:
        with dest.open('xb') as out:
            os.fchmod(out.fileno(), 0o600)
            proc = subprocess.run(['docker', 'exec', '-i', 'postgres-db', 'sh', '-c', shell],
                                  input=(password + '\n').encode(), stdout=out,
                                  stderr=subprocess.PIPE, timeout=1500, check=False)
    except (OSError, subprocess.TimeoutExpired):
        dest.unlink(missing_ok=True)
        fail('PG_DUMP_IO_ERROR')
    if proc.returncode != 0 or dest.stat().st_size < 128:
        dest.unlink(missing_ok=True)
        fail('BACKUP_FAILED_' + str(proc.returncode) + '_SEE_LOCAL_DOCKER_LOGS')
    with dest.open('rb') as fp:
        if fp.read(5) != b'PGDMP':
            dest.unlink(missing_ok=True)
            fail('BACKUP_NOT_CUSTOM_FORMAT')
    with dest.open('rb') as source:
        verified = subprocess.run(['docker', 'exec', '-i', 'postgres-db', 'pg_restore', '-l'],
                                  stdin=source, stdout=subprocess.DEVNULL,
                                  stderr=subprocess.PIPE, timeout=60, check=False)
    if verified.returncode:
        dest.unlink(missing_ok=True)
        fail('BACKUP_CATALOG_INVALID')
    say('PASS_C1_STUDIO_CONNECTIONS_MAIN_BACKUP: ' + str(dest))
    say('PRIVATE BACKUP: do not upload .dump files.')
    return dest


def apply_records(conn, items, admin_group, fingerprint):
    """Entire import is one transaction; never grant to runtime app role."""
    batch = str(uuid.uuid4())
    with conn.transaction():
        conn.execute('SELECT pg_advisory_xact_lock(%s,%s)', (15411, 201127))
        # Repeat critical checks under lock, including still-empty import tables.
        _actor, confirmed_admin, _, _ = preflight(conn)
        if confirmed_admin != admin_group:
            fail('ADMIN_GROUP_CHANGED_AFTER_PREFLIGHT')
        conn.execute('INSERT INTO ca_studio.object_admin_group(group_id) VALUES (%s::uuid)', (admin_group,))
        for row in items:
            args = (row['connection_id'], row['connection_name'], row['created_by'],
                    row['created_at'], row['updated_at'])
            conn.execute('''INSERT INTO ca_studio.object_catalog
                (object_type,object_id,object_name,object_status,created_by,created_at,updated_at)
                VALUES ('CONNECTION',%s::uuid,%s,'REKEY_REQUIRED',%s::uuid,
                        coalesce(%s::timestamptz,now()),coalesce(%s::timestamptz,now()))''', args)
            conn.execute('''INSERT INTO ca_studio.object_owner
                (object_type,object_id,owner_user_id) VALUES ('CONNECTION',%s::uuid,%s::uuid)''',
                (row['connection_id'], row['owner_user_id']))
            conn.execute('''INSERT INTO ca_studio.connection_metadata
                (connection_id,connector_type,server_host,server_port,database_name,
                login_username,auth_type,encrypt_transport,trust_server_certificate,
                connection_timeout_seconds,is_active,credential_state)
                VALUES (%s::uuid,%s,%s,%s,%s,%s,%s,%s,%s,%s,false,'REKEY_REQUIRED')''',
                (row['connection_id'],row['connector_type'],row['server_host'],row['server_port'],
                 row['database_name'],row['login_username'],row['auth_type'],
                 row['encrypt_transport'],row['trust_server_certificate'],
                 row['connection_timeout_seconds']))
            for s in row['shares']:
                conn.execute('''INSERT INTO ca_studio.object_share
                    (object_type,object_id,principal_type,principal_id,access_role,granted_by)
                    VALUES ('CONNECTION',%s::uuid,%s,%s::uuid,%s,%s::uuid)''',
                    (row['connection_id'],s['principal_type'],s['principal_id'],
                     s['access_role'],s['granted_by']))
        conn.execute('''INSERT INTO ca_studio.import_checkpoint
            (batch_id,source_system,source_snapshot_utc,object_type,object_count,manifest_sha256,validated)
            VALUES (%s::uuid,'BEAM',now(),'CONNECTION',%s,%s,false)''',
            (batch,len(items),fingerprint))
        connection_count = int(scalar(conn, "SELECT count(*) FROM ca_studio.connection_metadata"))
        owner_count = int(scalar(conn, "SELECT count(*) FROM ca_studio.object_owner WHERE object_type='CONNECTION'"))
        share_count = int(scalar(conn, "SELECT count(*) FROM ca_studio.object_share WHERE object_type='CONNECTION'"))
        if connection_count != len(items) or owner_count != len(items) or share_count != sum(len(x['shares']) for x in items):
            fail('POST_IMPORT_COUNT_MISMATCH')
        if scalar(conn, "SELECT count(*) FROM ca_studio.connection_metadata WHERE is_active OR credential_state <> 'REKEY_REQUIRED'"):
            fail('IMPORTED_CONNECTION_SECRET_STATE_UNSAFE')
        if scalar(conn, 'SELECT count(*) FROM ca_studio.connection_vault'):
            fail('IMPORTED_CONNECTION_VAULT_MUST_BE_EMPTY')
        if scalar(conn, "SELECT status FROM ca_studio.migration_control WHERE component='c1_studio_native'") != 'PREPARED':
            fail('MIGRATION_MARKER_UNEXPECTEDLY_CHANGED')
        if scalar(conn, "SELECT has_table_privilege('coreanalytics_app','ca_studio.connection_metadata','SELECT')"):
            fail('APP_ROLE_READ_PERMISSIONS_CHANGED')
        # Do NOT change checkpoint.validated: actor-visible != complete global inventory.
    return {'batch_id': batch, 'connections': connection_count,
            'owners': owner_count, 'shares': share_count}


def selftest():
    known_users = {str(uuid.uuid4()) for _ in range(3)}
    owner, grantee = list(known_users)[:2]
    known_groups = {str(uuid.uuid4())}
    src = {'connection_id':str(uuid.uuid4()), 'connection_name':'Dev local',
           'connection_type':'POSTGRESQL', 'server_host':'localhost', 'server_port':5432,
           'database_name':'db', 'created_by':owner, 'login_username':'alice',
           'encrypted_password':'VERY_SENSITIVE_SHOULD_NOT_BE_COPIED'}
    info = {'owner_user_id': owner, 'is_admin': True, 'shares':[{'principal_type':'USER','principal_id':grantee,'access_role':'EDITOR'}]}
    result = make_connection(src,info,known_users,known_groups)
    assert 'credential_state' not in result  # Written only as the SQL literal REKEY_REQUIRED
    assert 'encrypted_password' not in repr(result)
    assert 'VERY_SENSITIVE' not in repr(result)
    assert result['shares'][0]['access_role']=='EDITOR'
    assert len(safe_fingerprint([result]))==64
    try:
        make_connection(src, {'owner_user_id':owner,'is_admin':True,'shares':None},known_users,known_groups)
        raise AssertionError('Shares None must fail closed')
    except Stop as exc:
        assert str(exc)=='INCOMPLETE_OWNERSHIP_SHARES'
    assert 'HTTP_503' in _source_response_diagnostic(503, {'success':False, 'code':'MODE_NOT_SUPPORTED', 'message':'secret text'})
    assert 'CODE_MODE_NOT_SUPPORTED' in _source_response_diagnostic(503, {'success':False, 'code':'MODE_NOT_SUPPORTED'})
    assert _safe_source_token('password=12345') == 'UNSPECIFIED'
    assert _safe_source_token('PASSWORD_LEAK') == 'SUPPRESSED'
    assert _source_error_category('Invalid object name dbo.studio_foo') == 'SOURCE_SQL_SCHEMA_MISMATCH'
    assert _source_error_category('some password value') == 'UNCLASSIFIED'
    # Access diagnostic must only emit one of our fixed known source codes.
    from app.services.studio_object_access import AccessError
    assert _known_ownership_error(AccessError('OBJECT_NOT_REGISTERED', 404)) == 'OBJECT_NOT_REGISTERED'
    assert _known_ownership_error(AccessError('PASSWORD=secret', 403)) == 'SUPPRESSED'
    assert _known_ownership_error(AccessError('BEAM_OWNERSHIP_UNAVAILABLE', 503)) == 'BEAM_OWNERSHIP_UNAVAILABLE'
    say('PASS_C1_STUDIO_CONNECTIONS_SHADOW_SELFTEST')


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--apply', action='store_true', help='explicit DB write after backup and typed consent')
    parser.add_argument('--selftest', action='store_true', help='pure offline tests, no DB or BEAM')
    args = parser.parse_args()
    if args.selftest:
        selftest()
        return
    if not (BACKEND / 'app' / 'services' / 'studio_connections.py').is_file():
        fail('COREANALYTICS_SOURCE_FILES_MISSING')
    secret = getpass.getpass('Password PostgreSQL postgres (MAIN 127.0.0.1:5433): ')
    if not secret:
        fail('EMPTY_POSTGRES_PASSWORD')
    with pg_connect(secret, read_only=True) as pg:
        actor, admin_group, users, groups = preflight(pg)
    say('PASS_C1_STUDIO_SHADOW_FOUNDATION_PREFLIGHT')
    say('Reading actor-visible Connections and signed Ownership from BEAM (READ ONLY)...')
    items = import_source(actor, users, groups)
    fingerprint = safe_fingerprint(items)
    share_count = sum(len(x['shares']) for x in items)
    say('BEAM Connections visible to ADMIN actor: ' + str(len(items)))
    say('Ownership records: ' + str(len(items)) + '; sharing grants: ' + str(share_count))
    say('Source-enabled records: ' + str(sum(r['source_was_active'] for r in items)))
    say('Scope: actor-visible catalog ONLY; global source completeness not yet proven.')
    say('Imported connections will be INACTIVE / REKEY_REQUIRED; no vault secrets.')
    say('PostgreSQL runtime permissions stay fail-closed; BEAM provider remains active.')
    if not args.apply:
        report({'status':'DRY_RUN', 'scope':'ACTOR_VISIBLE_ONLY', 'source':'BEAM',
                'counts':{'connections':len(items),'ownership':len(items),'shares':share_count},
                'manifest_sha256':fingerprint, 'no_secrets_saved':True})
        say('DRY_RUN_ONLY: no backup/DB writes; rerun with --apply to import shadow metadata.')
        return
    typed = input('Type exactly ' + CONFIRM + ' to backup/import: ').strip()
    if typed != CONFIRM:
        say('CANCELLED. No database writes.')
        return
    backup_main(secret)
    with pg_connect(secret, read_only=False) as pg:
        outcome = apply_records(pg, items, admin_group, fingerprint)
    report({'status':'SHADOW_IMPORTED_NOT_LIVE', 'scope':'ACTOR_VISIBLE_ONLY',
            'source':'BEAM', 'target':'coreanalytics.ca_studio',
            'counts':{'connections':len(items),'ownership':len(items),'shares':share_count},
            'manifest_sha256':fingerprint, 'batch_id':outcome['batch_id'],
            'connection_credentials':'NOT_IMPORTED_REKEY_REQUIRED',
            'app_role':'FAIL_CLOSED', 'migration_marker':'PREPARED',
            'provider_cutover':False, 'checkpoint_validated':False})
    say('PASS_C1_STUDIO_CONNECTIONS_SHADOW_IMPORTED')
    say('PASS_C1_STUDIO_CONNECTIONS_OWNER_SHARES_COUNT')
    say('PASS_C1_STUDIO_CONNECTIONS_REKEY_AND_FAIL_CLOSED')
    say('No API/provider change. Full catalog reconciliation still required before cutover.')


if __name__ == '__main__':
    try:
        main()
    except Stop as exc:
        say('STOP_C1_STUDIO_CONNECTIONS_SHADOW: ' + str(exc))
        raise SystemExit(2) from None
    except KeyboardInterrupt:
        say('INTERRUPTED: no DB transaction committed unless PASS printed.')
        raise SystemExit(130) from None
    except Exception as exc:
        # Never print exception text: it may include secrets in BEAM/driver messages.
        say('STOP_C1_STUDIO_CONNECTIONS_SHADOW: ' + type(exc).__name__ +
            ' (source/DB details suppressed to protect credentials)')
        raise SystemExit(2) from None
