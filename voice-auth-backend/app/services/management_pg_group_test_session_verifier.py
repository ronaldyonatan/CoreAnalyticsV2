"""Real, isolated PostgreSQL session verifier for the C1 Group test candidate.

Do NOT register the HTTP candidate in server.py. Uses the exact candidate
connection and database; does not invoke identity_pg or BEAM services.
The adapter reauthorizes actor/session and RBAC in its write transaction.
"""
from __future__ import annotations

import hashlib
import re

from app.services import management_pg_group_candidate as candidate

_TOKEN = re.compile(r'^[A-Za-z0-9_-]{32,128}$', re.ASCII)


def verify_pg_test_session(cookie: str) -> dict[str, str] | None:
    """Return trusted identity or None; raise on infrastructure failure.

    Input is only the value of the HttpOnly core_session cookie. The `pg.`
    prefix selects the PostgreSQL identity domain; the SHA256 digest hashes
    the *raw* token, exactly as session_security.issue_session() does.
    """
    if not isinstance(cookie, str) or len(cookie) > 256 or not cookie.startswith('pg.'):
        return None
    raw = cookie[3:]
    if not _TOKEN.fullmatch(raw):
        return None
    # Reuse the adapter's guarded local/test-only connection, not the ordinary
    # production identity repository or its potentially different database.
    token_hash = hashlib.sha256(raw.encode('ascii')).hexdigest()
    with candidate._connection() as conn:
        database = conn.execute('SELECT current_database() AS db').fetchone()['db']
        # The connection guard already validates current_database() and rejects
        # administrative superusers. The query returns at most two matches to
        # fail closed if a schema unexpectedly allows duplicate token hashes.
        rows = conn.execute('''
            SELECT s.session_id::text AS session_id,
                   s.user_id::text AS user_id
            FROM ca_identity.user_session s
            JOIN ca_identity.user_account u ON u.user_id=s.user_id
            WHERE s.session_token_hash=%s
              AND s.auth_method='PASSWORD'
              AND s.revoked_at IS NULL
              AND s.expires_at > (clock_timestamp() AT TIME ZONE 'Asia/Jakarta')
              AND u.is_active AND NOT u.is_locked
            LIMIT 2
        ''', (token_hash,)).fetchall()
    if len(rows) != 1:
        return None
    row = rows[0]
    if not row.get('user_id') or not row.get('session_id'):
        return None
    return {'database': database, 'user_id': row['user_id'],
            'session_id': row['session_id']}
