"""E6-B optional PostgreSQL Ownership READ provider.

Fail-closed, no writes and no BEAM fallback. This provider must NOT be enabled
until authorized ownership/share records have been reconciled from BEAM.
"""
from __future__ import annotations

import os
import uuid

_ALLOWED_TYPES = frozenset({'CONNECTION', 'DATASET', 'PIPELINE', 'SCHEDULE', 'CHART', 'DASHBOARD'})


def _guid(value):
    from app.services.studio_object_access import AccessError
    try:
        return str(uuid.UUID(str(value)))
    except (TypeError, ValueError, AttributeError):
        raise AccessError('INVALID_UUID', 400) from None


def resolve_effective_role(actor, owner, is_admin, shares, groups):
    """Pure function: explicit owner > admin read-only > user/group shares."""
    if actor == owner:
        return 'OWNER'
    if is_admin:
        return 'ADMIN'
    eligible = [r['access_role'] for r in shares if
                (r['principal_type'] == 'USER' and r['principal_id'] == actor) or
                (r['principal_type'] == 'GROUP' and r['principal_id'] in groups)]
    if 'EDITOR' in eligible:
        return 'EDITOR'
    if 'VIEWER' in eligible:
        return 'VIEWER'
    return None


def _connect():
    from app.services.studio_object_access import AccessError
    if os.environ.get('STUDIO_OBJECT_ACCESS_PG_READ_ENABLED') != 'YES_LOCAL_ONLY':
        raise AccessError('PG_OWNERSHIP_READ_DISABLED', 503)
    if os.environ.get('CORE_IDENTITY_PG_HOST') not in {'127.0.0.1', 'localhost', '::1'}:
        raise AccessError('PG_OWNERSHIP_CONFIGURATION_INVALID', 503)
    if os.environ.get('CORE_IDENTITY_PG_PORT') != '5433':
        raise AccessError('PG_OWNERSHIP_CONFIGURATION_INVALID', 503)
    dbname = os.environ.get('CORE_IDENTITY_PG_DATABASE')
    # Explicit DB selection, no silent fallback. Test database only at E6-B.
    if dbname != 'coreanalytics_c1_test':
        raise AccessError('PG_OWNERSHIP_DATABASE_NOT_APPROVED', 503)
    if os.environ.get('CORE_IDENTITY_PG_USER') != 'coreanalytics_app':
        raise AccessError('PG_OWNERSHIP_CONFIGURATION_INVALID', 503)
    pw = os.environ.get('CORE_IDENTITY_PG_PASSWORD')
    if not pw:
        raise AccessError('PG_OWNERSHIP_CONFIGURATION_INVALID', 503)
    from psycopg import connect
    from psycopg.rows import dict_row
    return connect(host=os.environ['CORE_IDENTITY_PG_HOST'], port=5433,
                   dbname=dbname, user='coreanalytics_app', password=pw,
                   connect_timeout=5, row_factory=dict_row,
                   options='-c default_transaction_read_only=on -c statement_timeout=5000')


def read_object_access(actor_user_id, action, object_type, object_id):
    from app.services.studio_object_access import AccessError
    action = str(action or '').upper()
    obj_type = str(object_type or '').upper()
    if action not in {'GET', 'CHECK'}:
        raise AccessError('PG_OWNERSHIP_WRITE_DISABLED', 503)
    if obj_type not in _ALLOWED_TYPES:
        raise AccessError('INVALID_OBJECT_TYPE', 400)
    actor, obj_id = _guid(actor_user_id), _guid(object_id)
    try:
        with _connect() as conn, conn.cursor() as cur:
            cur.execute('''SELECT user_id FROM ca_identity.user_account
                           WHERE user_id=%s::uuid AND is_active AND NOT is_locked''', (actor,))
            if cur.fetchone() is None:
                raise AccessError('OBJECT_ACCESS_ACTOR_INACTIVE', 403)
            cur.execute('''SELECT owner_user_id::text AS owner_user_id
                           FROM ca_studio.object_owner
                           WHERE object_type=%s AND object_id=%s::uuid''', (obj_type, obj_id))
            owner_row = cur.fetchone()
            if owner_row is None:
                raise AccessError('OBJECT_NOT_REGISTERED', 404)
            owner = owner_row['owner_user_id']
            cur.execute('''SELECT EXISTS (
                             SELECT 1 FROM ca_identity.user_group_member ug
                             JOIN ca_identity.user_group g ON g.group_id=ug.group_id
                             JOIN ca_studio.object_admin_group ag ON ag.group_id=g.group_id
                             WHERE ug.user_id=%s::uuid AND g.is_active
                           ) AS is_admin''', (actor,))
            is_admin = bool(cur.fetchone()['is_admin'])
            cur.execute('''SELECT g.group_id::text AS group_id
                           FROM ca_identity.user_group_member ug
                           JOIN ca_identity.user_group g ON g.group_id=ug.group_id
                           WHERE ug.user_id=%s::uuid AND g.is_active''', (actor,))
            groups = {r['group_id'] for r in cur.fetchall()}
            cur.execute('''SELECT principal_type, principal_id::text AS principal_id, access_role
                           FROM ca_studio.object_share
                           WHERE object_type=%s AND object_id=%s::uuid
                           ORDER BY principal_type, principal_id''', (obj_type, obj_id))
            shares = cur.fetchall()
            role = resolve_effective_role(actor, owner, is_admin, shares, groups)
            if role is None:
                raise AccessError('OBJECT_ACCESS_DENIED', 403)
            if action == 'CHECK':
                return {'effective_role': role}
            # Existing GET response includes owner / admin status and shares.
            # Do not expose sharing directory to editors/viewers.
            return {'owner_user_id': owner, 'is_admin': is_admin,
                    'can_manage_sharing': actor == owner,
                    'shares': shares if role in {'OWNER', 'ADMIN'} else []}
    except AccessError:
        raise
    except Exception:
        # Never leak DB errors or silently fallback to BEAM.
        raise AccessError('PG_OWNERSHIP_UNAVAILABLE', 503) from None
