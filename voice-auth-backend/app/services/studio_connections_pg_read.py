"""E6-E2 isolated PostgreSQL Connections read preview (not wired to Flask).

Deliberately no write/create/test or secret recovery. All imported records remain
REKEY_REQUIRED and are presented as NOT usable regardless of source_is_active.
"""
from __future__ import annotations

import os
import uuid


class ConnectionPreviewError(RuntimeError):
    def __init__(self, code: str, status: int = 503):
        super().__init__(code)
        self.status = status


def _validated_uuid(value):
    try:
        return str(uuid.UUID(str(value)))
    except (TypeError, ValueError, AttributeError):
        raise ConnectionPreviewError('INVALID_UUID', 400) from None


def _connect():
    if os.getenv('STUDIO_CONNECTIONS_PG_PREVIEW_ENABLED') != 'YES_LOCAL_ONLY':
        raise ConnectionPreviewError('PG_CONNECTIONS_PREVIEW_DISABLED')
    if (os.getenv('CORE_IDENTITY_PG_HOST') not in ('localhost', '127.0.0.1', '::1')
            or os.getenv('CORE_IDENTITY_PG_PORT') != '5433'
            or os.getenv('CORE_IDENTITY_PG_DATABASE') != 'coreanalytics_c1_test'
            or os.getenv('CORE_IDENTITY_PG_USER') != 'coreanalytics_app'
            or not os.getenv('CORE_IDENTITY_PG_PASSWORD')):
        raise ConnectionPreviewError('PG_CONNECTIONS_PREVIEW_CONFIGURATION_INVALID')
    from psycopg import connect
    from psycopg.rows import dict_row
    return connect(
        host=os.environ['CORE_IDENTITY_PG_HOST'], port=5433,
        dbname='coreanalytics_c1_test', user='coreanalytics_app',
        password=os.environ['CORE_IDENTITY_PG_PASSWORD'], connect_timeout=5,
        row_factory=dict_row,
        options='-c default_transaction_read_only=on -c statement_timeout=5000',
    )


# The active actor is resolved from ca_identity, not from client-submitted roles.
# Admins only view; ownership/share rules remain in ca_studio native tables.
_READ_SQL = """
SELECT c.connection_id::text AS connection_id,
       c.connection_name, c.connection_type, c.server_host, c.server_port,
       c.database_name, c.auth_type, c.login_username, c.encrypt_transport,
       c.trust_server_certificate, c.connection_timeout_seconds,
       c.created_by::text AS created_by,
       o.owner_user_id::text AS owner_user_id,
       CASE
         WHEN o.owner_user_id = %(actor)s::uuid THEN 'OWNER'
         WHEN EXISTS (
             SELECT 1 FROM ca_identity.user_group_member gm
             JOIN ca_identity.user_group g ON g.group_id = gm.group_id
             JOIN ca_studio.object_admin_group ag ON ag.group_id = g.group_id
             WHERE gm.user_id = %(actor)s::uuid AND g.is_active
         ) THEN 'ADMIN'
         WHEN EXISTS (
             SELECT 1 FROM ca_studio.object_share s
             WHERE s.object_type='CONNECTION' AND s.object_id=c.connection_id
               AND s.access_role='EDITOR'
               AND ( (s.principal_type='USER' AND s.principal_id=%(actor)s::uuid)
                  OR (s.principal_type='GROUP' AND EXISTS (
                       SELECT 1 FROM ca_identity.user_group_member gm
                       JOIN ca_identity.user_group g ON g.group_id=gm.group_id
                       WHERE gm.user_id=%(actor)s::uuid AND gm.group_id=s.principal_id
                             AND g.is_active)))
         ) THEN 'EDITOR'
         WHEN EXISTS (
             SELECT 1 FROM ca_studio.object_share s
             WHERE s.object_type='CONNECTION' AND s.object_id=c.connection_id
               AND s.access_role='VIEWER'
               AND ( (s.principal_type='USER' AND s.principal_id=%(actor)s::uuid)
                  OR (s.principal_type='GROUP' AND EXISTS (
                       SELECT 1 FROM ca_identity.user_group_member gm
                       JOIN ca_identity.user_group g ON g.group_id=gm.group_id
                       WHERE gm.user_id=%(actor)s::uuid AND gm.group_id=s.principal_id
                             AND g.is_active)))
         ) THEN 'VIEWER'
       END AS effective_role
FROM ca_studio.e6e_connection_candidate c
JOIN ca_studio.object_owner o ON o.object_type='CONNECTION' AND o.object_id=c.connection_id
WHERE c.snapshot_id=%(snapshot)s::uuid
ORDER BY c.connection_name, c.connection_id
"""


def list_connections_preview(actor_user_id, snapshot_id):
    """Safe, detached list; no Flask route or production provider switch."""
    actor = _validated_uuid(actor_user_id)
    snapshot = _validated_uuid(snapshot_id)
    try:
        with _connect() as connection, connection.cursor() as cursor:
            cursor.execute("""SELECT 1 FROM ca_identity.user_account
                              WHERE user_id=%s::uuid AND is_active AND NOT is_locked""", (actor,))
            if not cursor.fetchone():
                raise ConnectionPreviewError('OBJECT_ACCESS_ACTOR_INACTIVE', 403)
            cursor.execute(_READ_SQL, {'actor': actor, 'snapshot': snapshot})
            rows = []
            for record in cursor.fetchall():
                role = record.pop('effective_role')
                if role is None:
                    continue
                record['effective_role'] = role
                record['credential_state'] = 'REKEY_REQUIRED'
                record['is_active'] = False  # migrated secrets are absent
                record['can_test_connection'] = False
                rows.append(record)
            return rows
    except ConnectionPreviewError:
        raise
    except Exception:
        raise ConnectionPreviewError('PG_CONNECTIONS_PREVIEW_UNAVAILABLE') from None


def mutate_connection_preview(*_args, **_kwargs):
    raise ConnectionPreviewError('PG_CONNECTIONS_WRITE_DISABLED')
