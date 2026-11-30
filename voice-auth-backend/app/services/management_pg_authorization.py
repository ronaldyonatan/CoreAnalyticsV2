"""Server-side PostgreSQL User Management edit permission (Phase 3G-C1-G2).

Read-only, deny by default; does not alter BEAM or any non-C1 route.
"""
from __future__ import annotations

from uuid import UUID

from app.services.identity_pg_repository import _connect


def can_edit_user_management(user_id: str) -> bool:
    """Require active, unlocked actor, active group and explicit menu edit grant."""
    try:
        uid = UUID(str(user_id))
    except (ValueError, TypeError, AttributeError):
        return False

    with _connect() as conn, conn.cursor() as cur:
        cur.execute(
            """
            SELECT EXISTS (
                SELECT 1
                FROM ca_identity.user_account u
                JOIN ca_identity.user_group_member ug
                  ON ug.user_id = u.user_id
                JOIN ca_identity.user_group grp
                  ON grp.group_id = ug.group_id
                 AND grp.is_active = TRUE
                JOIN ca_identity.group_menu_access gm
                  ON gm.group_id = grp.group_id
                JOIN ca_identity.menu m
                  ON m.menu_id = gm.menu_id
                 AND m.is_active = TRUE
                WHERE u.user_id = %s
                  AND u.is_active = TRUE
                  AND u.is_locked = FALSE
                  AND m.menu_code = 'USER_MANAGEMENT'
                  AND gm.can_view = TRUE
                  AND gm.can_edit = TRUE
            ) AS allowed
            """,
            (uid,),
        )
        row = cur.fetchone()
        return bool(row and row['allowed'] is True)
