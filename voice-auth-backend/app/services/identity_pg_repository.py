"""Native CoreAnalytics Identity PG repository (Phase 3B, NOT wired to Flask).

All SQL is parameterized and constrained to local ca_identity schema.
Do NOT replace the BEAM client with this module until the other endpoints migrate.
"""
from __future__ import annotations

import os
from app.services.studio_pg_transport import postgres_transport
from datetime import datetime, timedelta
from typing import Any
from uuid import UUID


def _connect(*, write: bool = False):
    from app.services.core_pg_pool import connect as pg_connect
    from psycopg.rows import dict_row

    host = os.getenv("CORE_IDENTITY_PG_HOST", "127.0.0.1")
    transport = postgres_transport(os.environ, "CORE_IDENTITY_PG", host)
    if os.getenv('CORE_IDENTITY_PG_DATABASE', 'coreanalytics') not in ('coreanalytics', 'coreanalytics_c1_migration_test'):
        raise RuntimeError('Phase 3B PostgreSQL Identity requires local coreanalytics database')
    if os.getenv('CORE_IDENTITY_PG_USER', 'coreanalytics_app') != 'coreanalytics_app':
        raise RuntimeError('Phase 3B requires coreanalytics_app; no elevated accounts')
    if write and os.getenv('CORE_IDENTITY_PG_ENABLE_WRITES') != 'YES_LOCAL_ONLY':
        raise RuntimeError('Write operations are disabled; set CORE_IDENTITY_PG_ENABLE_WRITES=YES_LOCAL_ONLY for isolated tests only')
    password = os.getenv('CORE_IDENTITY_PG_PASSWORD')
    if not password:
        raise RuntimeError('CORE_IDENTITY_PG_PASSWORD is required')
    return pg_connect(
        host=host,
        **transport,
        port=int(os.getenv('CORE_IDENTITY_PG_PORT', '5433')),
        dbname=os.getenv('CORE_IDENTITY_PG_DATABASE', 'coreanalytics'), user='coreanalytics_app', password=password,
        row_factory=dict_row, connect_timeout=5,
        application_name='coreanalytics_phase3b_identity',
        options='-c statement_timeout=10000 -c TimeZone=Asia/Jakarta' +
                (' -c default_transaction_read_only=on' if not write else ''),
    )


def _uuid(value: str) -> UUID:
    return UUID(str(value))


def _response(row: dict[str, Any] | None) -> dict[str, Any]:
    """Return same outer envelope as CoreApiClient._post_mode, for future adapters."""
    return {'data': [row] if row else []}


class IdentityPgRepository:
    """Local-only baseline methods. Does not handle voice or password-reset flows."""

    def get_user_auth(self, username: str) -> dict[str, Any]:
        with _connect() as conn, conn.cursor() as cur:
            cur.execute('''
                SELECT user_id, username, display_name, email, password_hash,
                       is_active, is_locked, failed_login_count
                FROM ca_identity.user_account
                WHERE lower(username) = lower(%s) LIMIT 1
            ''', (username.strip(),))
            row = cur.fetchone()
            if row:
                row['user_id'] = str(row['user_id'])
                row['success'] = True
            return _response(row)

    def get_user_access(self, user_id: str) -> dict[str, Any]:
        uid = _uuid(user_id)
        with _connect() as conn, conn.cursor() as cur:
            cur.execute('''
                SELECT g.group_id, g.group_code, g.group_name
                FROM ca_identity.user_group_member ug
                JOIN ca_identity.user_group g ON g.group_id = ug.group_id
                WHERE ug.user_id = %s AND g.is_active
                ORDER BY g.group_code
            ''', (uid,))
            groups = [{**g, 'group_id': str(g['group_id'])} for g in cur.fetchall()]
            cur.execute('''
                SELECT DISTINCT m.menu_id, m.menu_code, m.menu_name, m.parent_menu_id,
                       m.route_key, m.icon_key, m.sort_order
                FROM ca_identity.user_group_member ug
                JOIN ca_identity.user_group g ON g.group_id = ug.group_id AND g.is_active
                JOIN ca_identity.group_menu_access gm ON gm.group_id = ug.group_id AND gm.can_view
                JOIN ca_identity.menu m ON m.menu_id = gm.menu_id AND m.is_active
                WHERE ug.user_id = %s
                ORDER BY m.sort_order, m.menu_code, m.menu_id
            ''', (uid,))
            menus = []
            for m in cur.fetchall():
                menus.append({**m, 'menu_id': str(m['menu_id']),
                              'parent_menu_id': str(m['parent_menu_id']) if m['parent_menu_id'] else None})
            import json
            return _response({'success': True, 'groups_json': json.dumps(groups),
                              'menus_json': json.dumps(menus)})

    def record_login_failure(self, *, user_id: str) -> dict[str, Any]:
        with _connect(write=True) as conn, conn.cursor() as cur:
            cur.execute('''
                UPDATE ca_identity.user_account
                SET failed_login_count = failed_login_count + 1,
                    last_failed_login_at = (clock_timestamp() AT TIME ZONE 'Asia/Jakarta'),
                    is_locked = (failed_login_count + 1 >= 3),
                    locked_at = CASE WHEN failed_login_count + 1 >= 3
                                THEN (clock_timestamp() AT TIME ZONE 'Asia/Jakarta') ELSE locked_at END,
                    lock_reason = CASE WHEN failed_login_count + 1 >= 3 THEN 'LOGIN_FAILURE' ELSE lock_reason END,
                    updated_at = (clock_timestamp() AT TIME ZONE 'Asia/Jakarta')
                WHERE user_id = %s AND is_active AND NOT is_locked
                RETURNING failed_login_count, is_locked
            ''', (_uuid(user_id),))
            row = cur.fetchone()
            if row is None:
                raise RuntimeError('Login state could not be updated')
            return _response({'success': True, **row})

    def record_login_success(self, *, user_id: str) -> dict[str, Any]:
        with _connect(write=True) as conn, conn.cursor() as cur:
            cur.execute('''
                UPDATE ca_identity.user_account
                SET failed_login_count=0, last_failed_login_at=NULL, updated_at=(clock_timestamp() AT TIME ZONE 'Asia/Jakarta')
                WHERE user_id=%s AND is_active AND NOT is_locked
                RETURNING failed_login_count, is_locked
            ''', (_uuid(user_id),))
            row = cur.fetchone()
            if not row:
                raise RuntimeError('Active user not found or locked')
            return _response({'success': True, **row})

    def add_login_log(self, *, username: str | None, auth_method: str, is_success: bool,
                      user_id: str | None = None, session_id: str | None = None,
                      failure_code: str | None = None, failure_detail: str | None = None,
                      ip_address: str | None = None, user_agent: str | None = None) -> dict[str, Any]:
        with _connect(write=True) as conn, conn.cursor() as cur:
            cur.execute('''
                INSERT INTO ca_identity.login_event
                (user_id, session_id, username, auth_method, is_success,
                 failure_code, failure_detail, ip_address, user_agent)
                VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s)
                RETURNING login_log_id
            ''', (_uuid(user_id) if user_id else None, _uuid(session_id) if session_id else None,
                  username, auth_method, is_success, failure_code, failure_detail,
                  ip_address, user_agent))
            return _response({'success': True, 'login_log_id': cur.fetchone()['login_log_id']})

    def create_user_session(self, *, user_id: str, token_hash: str,
                            auth_method: str, ip_address: str | None = None,
                            user_agent: str | None = None, ttl_minutes: int = 480,
                            voice_profile_id: str | None = None) -> dict[str, Any]:
        if auth_method not in ('PASSWORD', 'VOICE') or not (5 <= ttl_minutes <= 480):
            raise ValueError('Invalid session settings')
        if auth_method == 'VOICE':
            from app.services.identity_provider import pg_voice_enabled
            if not pg_voice_enabled() or not voice_profile_id:
                raise RuntimeError('Native voice session not enabled')
        if len(token_hash) != 64 or any(x not in '0123456789abcdef' for x in token_hash):
            raise ValueError('Session digest must be lowercase SHA256 hex')
        if auth_method == 'VOICE':
            with _connect(write=True) as conn, conn.cursor() as cur:
                cur.execute('''
                    INSERT INTO ca_identity.user_session
                    (user_id,session_token_hash,auth_method,created_ip,user_agent,expires_at)
                    SELECT u.user_id,%s,%s,%s,%s,(clock_timestamp() AT TIME ZONE 'Asia/Jakarta') + %s * interval '1 minute'
                    FROM ca_identity.user_account u JOIN ca_identity.voice_profile p ON p.user_id=u.user_id
                    WHERE u.user_id=%s AND u.is_active AND NOT u.is_locked
                      AND p.voice_profile_id=%s AND p.is_active
                    RETURNING session_id
                ''', (token_hash, auth_method, ip_address, user_agent, ttl_minutes,
                      _uuid(user_id), _uuid(voice_profile_id)))
                row=cur.fetchone()
                if not row:
                    raise RuntimeError('Voice profile or account no longer active')
                return _response({'success': True, 'code': 'SESSION_CREATED', 'session_id': str(row['session_id'])})
        with _connect(write=True) as conn, conn.cursor() as cur:
            cur.execute('''
                INSERT INTO ca_identity.user_session
                (user_id,session_token_hash,auth_method,created_ip,user_agent,expires_at)
                SELECT user_id,%s,%s,%s,%s,(clock_timestamp() AT TIME ZONE 'Asia/Jakarta') + %s * interval '1 minute'
                FROM ca_identity.user_account WHERE user_id=%s AND is_active AND NOT is_locked
                RETURNING session_id
            ''', (token_hash, auth_method, ip_address, user_agent, ttl_minutes, _uuid(user_id)))
            row = cur.fetchone()
            if not row:
                raise RuntimeError('Session user inactive, locked or missing')
            return _response({'success': True, 'code': 'SESSION_CREATED', 'session_id': str(row['session_id'])})

    def validate_user_session(self, *, token_hash: str) -> dict[str, Any]:
        with _connect() as conn, conn.cursor() as cur:
            cur.execute('''
                SELECT s.session_id, s.user_id, s.auth_method, u.username, u.display_name, u.email
                FROM ca_identity.user_session s
                JOIN ca_identity.user_account u ON u.user_id=s.user_id
                WHERE s.session_token_hash=%s AND s.revoked_at IS NULL
                  AND s.expires_at > (clock_timestamp() AT TIME ZONE 'Asia/Jakarta')
                  AND u.is_active AND NOT u.is_locked
            ''', (token_hash,))
            row = cur.fetchone()
            if row is None:
                return _response({'success': False, 'code': 'SESSION_INVALID'})
            row.update({'success': True, 'code': 'SESSION_VALID',
                        'session_id': str(row['session_id']), 'user_id': str(row['user_id'])})
            return _response(row)

    def revoke_user_session(self, *, token_hash: str, reason: str = 'LOGOUT') -> dict[str, Any]:
        with _connect(write=True) as conn, conn.cursor() as cur:
            cur.execute('''
                UPDATE ca_identity.user_session
                SET revoked_at=(clock_timestamp() AT TIME ZONE 'Asia/Jakarta'), revoked_reason=%s
                WHERE session_token_hash=%s AND revoked_at IS NULL
                RETURNING session_id
            ''', (reason[:100], token_hash))
            # idempotent logout: if already revoked treat as success
            return _response({'success': True, 'code': 'SESSION_REVOKED'})


    def change_user_password(self, *, user_id: str, password_hash: str,
                             expected_password_hash: str) -> dict[str, Any]:
        '''Compare-and-swap password and revoke ALL sessions in one transaction.

        Only the session-bound identity may invoke this through the PG route.
        Hash comparison prevents concurrent password changes from succeeding with
        an already-obsolete password.
        '''
        if not password_hash or not expected_password_hash or password_hash == expected_password_hash:
            raise ValueError('Invalid password rotation')
        with _connect(write=True) as conn, conn.cursor() as cur:
            cur.execute('''
                UPDATE ca_identity.user_account
                SET password_hash=%s,
                    failed_login_count=0,
                    updated_at=(clock_timestamp() AT TIME ZONE 'Asia/Jakarta')
                WHERE user_id=%s AND password_hash=%s AND is_active AND NOT is_locked
                RETURNING user_id
            ''', (password_hash, _uuid(user_id), expected_password_hash))
            if cur.fetchone() is None:
                return _response({'success': False, 'code': 'PASSWORD_CHANGE_CONFLICT',
                                  'message': 'Password telah berubah. Login kembali.'})
            cur.execute('''
                UPDATE ca_identity.user_session
                SET revoked_at=(clock_timestamp() AT TIME ZONE 'Asia/Jakarta'),
                    revoked_reason='PASSWORD_CHANGED'
                WHERE user_id=%s AND revoked_at IS NULL
            ''', (_uuid(user_id),))
            # Both UPDATEs commit together; any failure rolls back password too.
            return _response({'success': True, 'code': 'PASSWORD_CHANGED',
                              'message': 'Password berhasil diubah. Silakan login kembali.'})


    # Phase 3F2A: prepared repository primitives. Routes remain disabled.
    # All timestamps use the same Jakarta-local convention as migrated schema.
    def lookup_password_reset(self, identifier: str) -> dict[str, Any]:
        identifier = (identifier or '').strip()
        if not identifier:
            return _response(None)
        with _connect() as conn, conn.cursor() as cur:
            cur.execute('''SELECT user_id, username, display_name, email, is_active, is_locked
                           FROM ca_identity.user_account
                           WHERE lower(username)=lower(%s) OR email_normalized=lower(%s)
                           LIMIT 1''', (identifier, identifier))
            row = cur.fetchone()
            if row:
                row['user_id'] = str(row['user_id'])
                row['success'] = True
            return _response(row)

    def issue_password_reset(self, *, user_id: str, token_hash: str,
                             ip_address: str | None = None, ttl_minutes: int = 10,
                             max_requests: int = 3, window_minutes: int = 15,
                             expected_email: str | None = None) -> dict[str, Any]:
        if not (5 <= ttl_minutes <= 30 and 1 <= max_requests <= 10 and 1 <= window_minutes <= 60):
            raise ValueError('Invalid reset rate settings')
        if len(token_hash) != 64 or any(c not in '0123456789abcdef' for c in token_hash):
            raise ValueError('Invalid OTP digest')
        uid = _uuid(user_id)
        with _connect(write=True) as conn, conn.cursor() as cur:
            # A row lock on user serializes issuance for this user, including rate checks.
            cur.execute('''SELECT user_id FROM ca_identity.user_account
                           WHERE user_id=%s AND is_active AND NOT is_locked AND email IS NOT NULL
                             AND (%s::text IS NULL OR email=%s)
                           FOR UPDATE''', (uid, expected_email, expected_email))
            if cur.fetchone() is None:
                return _response({'success': False, 'code': 'RESET_NOT_AVAILABLE'})
            cur.execute('''SELECT count(*) AS n FROM ca_identity.password_reset_token
                           WHERE user_id=%s AND created_at >
                                 (clock_timestamp() AT TIME ZONE 'Asia/Jakarta') - %s * interval '1 minute' ''',
                        (uid, window_minutes))
            if cur.fetchone()['n'] >= max_requests:
                return _response({'success': False, 'code': 'RESET_RATE_LIMITED'})
            # Invalidate outstanding challenges; no DELETE privilege is necessary.
            cur.execute('''UPDATE ca_identity.password_reset_token
                           SET revoked_at=(clock_timestamp() AT TIME ZONE 'Asia/Jakarta')
                           WHERE user_id=%s AND used_at IS NULL AND revoked_at IS NULL''', (uid,))
            cur.execute('''INSERT INTO ca_identity.password_reset_token
                           (user_id, token_hash, expires_at, requested_ip, request_ip)
                           VALUES (%s,%s,(clock_timestamp() AT TIME ZONE 'Asia/Jakarta') +
                                   %s * interval '1 minute',%s,%s)
                           RETURNING reset_token_id''',
                        (uid, token_hash, ttl_minutes, ip_address, ip_address))
            return _response({'success': True, 'code': 'RESET_ISSUED',
                              'reset_token_id': str(cur.fetchone()['reset_token_id'])})

    def revoke_password_reset(self, *, reset_token_id: str) -> dict[str, Any]:
        with _connect(write=True) as conn, conn.cursor() as cur:
            cur.execute('''UPDATE ca_identity.password_reset_token
                           SET revoked_at=(clock_timestamp() AT TIME ZONE 'Asia/Jakarta')
                           WHERE reset_token_id=%s AND used_at IS NULL AND revoked_at IS NULL''',
                        (_uuid(reset_token_id),))
            return _response({'success': True, 'code': 'RESET_REVOKED'})

    def verify_password_reset(self, *, user_id: str, token_hash: str,
                              reset_token_hash: str, max_attempts: int = 5) -> dict[str, Any]:
        import hmac
        if not (1 <= max_attempts <= 10):
            raise ValueError('Invalid attempt policy')
        if any(len(v) != 64 or any(c not in '0123456789abcdef' for c in v)
               for v in (token_hash, reset_token_hash)):
            raise ValueError('Invalid reset digest')
        uid = _uuid(user_id)
        with _connect(write=True) as conn, conn.cursor() as cur:
            # Lock the user so issuance and verification cannot race.
            cur.execute('''SELECT user_id FROM ca_identity.user_account
                           WHERE user_id=%s AND is_active AND NOT is_locked FOR UPDATE''', (uid,))
            if cur.fetchone() is None:
                return _response({'success': False, 'code': 'RESET_CODE_INVALID'})
            cur.execute('''SELECT reset_token_id, token_hash, verification_attempts
                           FROM ca_identity.password_reset_token
                           WHERE user_id=%s AND used_at IS NULL AND revoked_at IS NULL
                             AND verified_at IS NULL
                             AND expires_at > (clock_timestamp() AT TIME ZONE 'Asia/Jakarta')
                           ORDER BY created_at DESC, reset_token_id DESC LIMIT 1 FOR UPDATE''', (uid,))
            row = cur.fetchone()
            if row is None:
                return _response({'success': False, 'code': 'RESET_CODE_INVALID'})
            if row['verification_attempts'] >= max_attempts:
                return _response({'success': False, 'code': 'RESET_ATTEMPTS_EXCEEDED'})
            if not hmac.compare_digest(row['token_hash'], token_hash):
                cur.execute('''UPDATE ca_identity.password_reset_token
                               SET verification_attempts=verification_attempts+1
                               WHERE reset_token_id=%s''', (row['reset_token_id'],))
                return _response({'success': False,
                                  'code': ('RESET_ATTEMPTS_EXCEEDED'
                                           if row['verification_attempts']+1 >= max_attempts
                                           else 'RESET_CODE_INVALID')})
            cur.execute('''UPDATE ca_identity.password_reset_token
                           SET verified_at=(clock_timestamp() AT TIME ZONE 'Asia/Jakarta'),
                               reset_session_hash=%s
                           WHERE reset_token_id=%s AND verified_at IS NULL''',
                        (reset_token_hash, row['reset_token_id']))
            return _response({'success': True, 'code': 'RESET_CODE_VERIFIED'})

    def apply_password_reset(self, *, reset_token_hash: str, password_hash: str) -> dict[str, Any]:
        from app.services.identity_provider import pg_reset_production_enabled

        if len(reset_token_hash) != 64 or any(c not in '0123456789abcdef' for c in reset_token_hash):
            raise ValueError('Invalid reset token digest')
        if not password_hash.startswith('$argon2id$'):
            raise ValueError('Expected Argon2id password hash')
        with _connect(write=True) as conn, conn.cursor() as cur:
            # Resolve owner without row lock, then acquire locks consistently:
            # user -> challenge (same order as issue/verify).
            cur.execute('''SELECT t.user_id FROM ca_identity.password_reset_token t
                           JOIN ca_identity.user_account u ON u.user_id=t.user_id
                           WHERE (%s OR u.username='ca_phase3f_test')
                             AND t.reset_session_hash=%s AND t.verified_at IS NOT NULL
                             AND t.used_at IS NULL AND t.revoked_at IS NULL
                             AND t.expires_at > (clock_timestamp() AT TIME ZONE 'Asia/Jakarta')
                           LIMIT 1''', (pg_reset_production_enabled(), reset_token_hash))
            owner = cur.fetchone()
            if owner is None:
                return _response({'success': False, 'code': 'RESET_TOKEN_INVALID'})
            cur.execute('''SELECT user_id FROM ca_identity.user_account
                           WHERE user_id=%s AND is_active AND NOT is_locked FOR UPDATE''',
                        (owner['user_id'],))
            if cur.fetchone() is None:
                return _response({'success': False, 'code': 'RESET_TOKEN_INVALID'})
            # Revalidate while holding token lock; handles concurrent consume/revoke.
            cur.execute('''SELECT reset_token_id, user_id FROM ca_identity.password_reset_token
                           WHERE reset_session_hash=%s AND user_id=%s AND verified_at IS NOT NULL
                             AND used_at IS NULL AND revoked_at IS NULL
                             AND expires_at > (clock_timestamp() AT TIME ZONE 'Asia/Jakarta')
                           FOR UPDATE''', (reset_token_hash, owner['user_id']))
            row = cur.fetchone()
            if row is None:
                return _response({'success': False, 'code': 'RESET_TOKEN_INVALID'})
            cur.execute('''UPDATE ca_identity.user_account
                           SET password_hash=%s, failed_login_count=0,
                               updated_at=(clock_timestamp() AT TIME ZONE 'Asia/Jakarta')
                           WHERE user_id=%s AND is_active AND NOT is_locked
                           RETURNING user_id''', (password_hash, row['user_id']))
            if cur.fetchone() is None:
                return _response({'success': False, 'code': 'RESET_TOKEN_INVALID'})
            cur.execute('''UPDATE ca_identity.password_reset_token
                           SET used_at=(clock_timestamp() AT TIME ZONE 'Asia/Jakarta')
                           WHERE reset_token_id=%s AND used_at IS NULL''', (row['reset_token_id'],))
            cur.execute('''UPDATE ca_identity.user_session
                           SET revoked_at=(clock_timestamp() AT TIME ZONE 'Asia/Jakarta'),
                               revoked_reason='PASSWORD_RESET'
                           WHERE user_id=%s AND revoked_at IS NULL''', (row['user_id'],))
            return _response({'success': True, 'code': 'PASSWORD_RESET_SUCCESS'})


identity_pg = IdentityPgRepository()
