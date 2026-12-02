"""Audited PostgreSQL user management writes with operation-specific gates."""
from __future__ import annotations

import json
import os
import re
import uuid
from contextlib import contextmanager
from typing import Any

UUID_RE = re.compile(r"^[0-9a-fA-F]{8}(?:-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}$")
EMAIL_RE = re.compile(r"[^\s@]+@[^\s@]+\.[^\s@]+")
NOW_SQL = "(clock_timestamp() AT TIME ZONE 'Asia/Jakarta')"
# Temporary C1-H3 restriction; DO NOT reuse as a permanent production policy.
C1_H3_DISPOSABLE_USER_ID = "d5f4bdc4-4ffa-466c-9fe9-9b688f8b685e"
USER_FIELDS = """user_id::text AS user_id, username, display_name, email,
    is_active, is_locked, failed_login_count, locked_at, lock_reason,
    last_failed_login_at, created_at, updated_at"""


class C1WriteDisabled(RuntimeError):
    pass


class C1InvalidInput(ValueError):
    pass


def c1_write_enabled() -> bool:
    """Requires a dedicated opt-in in addition to the existing 3G-B PG preview.

    Not sufficient to enable HTTP writes: the existing before_request gate stays.
    """
    return (
        os.getenv("CORE_IDENTITY_PG_MANAGEMENT_C1_WRITE", "") == "YES_LOCAL_ONLY"
        and os.getenv("CORE_IDENTITY_PG_MANAGEMENT_READ_PROVIDER", "").lower() == "postgres"
        and os.getenv("CORE_IDENTITY_PASSWORD_PROVIDER", "").lower() == "postgres"
        and os.getenv("CORE_IDENTITY_PG_ENABLE_WRITES", "") == "YES_LOCAL_ONLY"
        and os.getenv("CORE_IDENTITY_PG_HOST", "") in ("127.0.0.1", "localhost", "::1")
        and os.getenv("CORE_IDENTITY_PG_PORT", "") == "5433"
        and os.getenv("CORE_IDENTITY_PG_DATABASE", "") == "coreanalytics"
        and os.getenv("CORE_IDENTITY_PG_USER", "") == "coreanalytics_app"
    )


def production_profile_write_enabled() -> bool:
    return (
        os.getenv("CORE_IDENTITY_PG_PROFILE_WRITE_PRODUCTION") == "YES"
        and os.getenv("CORE_IDENTITY_PG_MANAGEMENT_READ_PROVIDER", "").lower() == "postgres"
        and os.getenv("CORE_IDENTITY_PASSWORD_PROVIDER", "").lower() == "postgres"
        and os.getenv("CORE_IDENTITY_PG_ENABLE_WRITES") == "YES_LOCAL_ONLY"
        and os.getenv("CORE_IDENTITY_PG_DATABASE") == "coreanalytics"
        and os.getenv("CORE_IDENTITY_PG_USER") == "coreanalytics_app"
    )


@contextmanager
def _write_conn():
    if not c1_write_enabled():
        raise C1WriteDisabled("PG C1 write provider is disabled")
    # Late import prevents database connection while importing the module.
    import psycopg
    from psycopg.rows import dict_row

    with psycopg.connect(
        host=os.environ["CORE_IDENTITY_PG_HOST"],
        port=5433,
        dbname="coreanalytics",
        user="coreanalytics_app",
        password=os.environ["CORE_IDENTITY_PG_PASSWORD"],
        row_factory=dict_row,
        connect_timeout=5,
    ) as conn:
        # A single connection context commits only when all statements succeed.
        # No auto-commit; exceptions roll back both mutation and audit.
        yield conn


def _valid_uuid(value: str) -> str:
    value = str(value or "")
    if not UUID_RE.fullmatch(value):
        raise C1InvalidInput("Invalid UUID")
    return str(uuid.UUID(value))


def _actor(actor_id: str, target_id: str, *, self_disable: bool = False) -> str:
    actor = _valid_uuid(actor_id)
    if self_disable and actor == target_id:
        raise C1InvalidInput("SELF_DEACTIVATION_FORBIDDEN")
    return actor


def _require_disposable_target(user_id: str) -> None:
    # Fail closed even if another caller invokes this adapter outside HTTP.
    if user_id != C1_H3_DISPOSABLE_USER_ID:
        raise C1InvalidInput("C1_H3_TARGET_NOT_ALLOWED")


def _authorize_locked(c: Any, *, actor_id: str, session_id: str | None) -> None:
    """C1-H3-D2: Lock actor and session before permission revalidation.

    Membership and permission remain SELECT-only.
    Cross-writer authorization concurrency is not yet guaranteed.
    """
    if not session_id:
        raise C1InvalidInput("C1_SESSION_REQUIRED")

    actor = _valid_uuid(actor_id)
    sid = _valid_uuid(session_id)

    # C1-H3-E5-D7D: Global authorization transaction barrier.
    # Permission/membership writers MUST acquire the EXCLUSIVE
    # advisory transaction lock with the same key before changes.
    # Shared lock alone does not protect against uncoordinated writers.
    c.execute(
        "SELECT pg_advisory_xact_lock_shared(%s, %s)",
        (130014, 1),
    )

    actor_row = c.execute("""
        SELECT user_id
        FROM ca_identity.user_account
        WHERE user_id = %s::uuid
          AND is_active = TRUE
          AND is_locked = FALSE
        FOR NO KEY UPDATE
    """, (actor,)).fetchone()

    if actor_row is None:
        raise C1WriteDisabled("C1_TRANSACTION_PERMISSION_DENIED")

    session_row = c.execute(f"""
        SELECT session_id
        FROM ca_identity.user_session
        WHERE session_id = %s::uuid
          AND user_id = %s::uuid
          AND revoked_at IS NULL
          AND expires_at > {NOW_SQL}
        FOR NO KEY UPDATE
    """, (sid, actor)).fetchone()

    if session_row is None:
        raise C1WriteDisabled("C1_TRANSACTION_PERMISSION_DENIED")

    authorized = c.execute("""
        SELECT TRUE AS allowed
        FROM ca_identity.user_group_member AS ug
        JOIN ca_identity.user_group AS g
          ON g.group_id = ug.group_id
        JOIN ca_identity.group_menu_access AS gm
          ON gm.group_id = g.group_id
        JOIN ca_identity.menu AS m
          ON m.menu_id = gm.menu_id
        WHERE ug.user_id = %s::uuid
          AND g.is_active = TRUE
          AND m.is_active = TRUE
          AND m.menu_code = 'USER_MANAGEMENT'
          AND gm.can_view = TRUE
          AND gm.can_edit = TRUE
        LIMIT 1
    """, (actor,)).fetchone()

    if authorized is None:
        raise C1WriteDisabled("C1_TRANSACTION_PERMISSION_DENIED")



def _validate_profile(display_name: str, email: str) -> tuple[str, str, str]:
    display_name = str(display_name or "").strip()
    email = str(email or "").strip()
    if not display_name:
        raise C1InvalidInput("DISPLAY_NAME_REQUIRED")
    if len(display_name) > 200:
        raise C1InvalidInput("DISPLAY_NAME_TOO_LONG")
    if not email:
        raise C1InvalidInput("EMAIL_REQUIRED")
    if len(email) > 320 or EMAIL_RE.fullmatch(email) is None:
        raise C1InvalidInput("EMAIL_INVALID")
    return display_name, email, email.lower()


def _audit(c: Any, *, actor_id: str, target_id: str, action: str,
           session_id: str | None = None) -> None:
    sid = _valid_uuid(session_id) if session_id else None
    # Keep metadata minimal: no email, password, token, or PII in audit.
    c.execute("""INSERT INTO ca_identity.activity_event
        (user_id, session_id, activity_type, module, action,
         path, http_method, description, metadata)
        VALUES (%s::uuid, %s::uuid, 'MANAGEMENT', 'USER_MANAGEMENT', %s,
                NULL, NULL, 'Native PG C1 user management', %s)""",
        (actor_id, sid, action, json.dumps({"target_user_id": target_id})))


def _get_locked(c: Any, user_id: str) -> dict[str, Any] | None:
    return c.execute(f"""SELECT {USER_FIELDS}
        FROM ca_identity.user_account WHERE user_id = %s::uuid FOR UPDATE""",
        (user_id,)).fetchone()


def _get_after(c: Any, user_id: str) -> dict[str, Any]:
    return c.execute(f"""SELECT {USER_FIELDS}
        FROM ca_identity.user_account WHERE user_id = %s::uuid""",
        (user_id,)).fetchone()


def _result(row: dict[str, Any] | None, success_code: str,
            message: str) -> dict[str, Any]:
    if row is None:
        return {"data": [{"success": False, "code": "USER_NOT_FOUND"}]}
    return {"data": [{**row, "success": True, "code": success_code, "message": message}]}


class ManagementPgWriteAdapter:
    """Repository API shaped like legacy core_api; caller supplies vetted actor.

    This adapter does NOT enforce HTTP session/RBAC/CSRF. Do not attach routes
    until the C1-B guard and negative tests are implemented and reviewed.
    """

    def update_user_profile(self, *, user_id: str, display_name: str, email: str,
                            actor_id: str, session_id: str | None = None) -> dict[str, Any]:
        uid = _valid_uuid(user_id)
        actor = _actor(actor_id, uid)
        name, email, normalized = _validate_profile(display_name, email)
        production = production_profile_write_enabled()
        if production:
            from app.services.identity_pg_repository import _connect
            connection = _connect(write=True)
        else:
            _require_disposable_target(uid)
            connection = _write_conn()
        with connection as c:
            _authorize_locked(c, actor_id=actor, session_id=session_id)
            previous = _get_locked(c, uid)
            if previous is None:
                return _result(None, "USER_UPDATED", "")
            # Unique index ux_core_user_email_normalized_ci enforces concurrency safety.
            c.execute(f"""UPDATE ca_identity.user_account
                SET display_name=%s, email=%s, email_normalized=%s,
                    updated_at={NOW_SQL} WHERE user_id=%s::uuid""",
                (name, email, normalized, uid))
            if production and previous["email"] != email:
                # An OTP sent to the previous address must not survive an email change.
                c.execute(f"""UPDATE ca_identity.password_reset_token
                    SET revoked_at={NOW_SQL}
                    WHERE user_id=%s::uuid AND used_at IS NULL AND revoked_at IS NULL""", (uid,))
            _audit(c, actor_id=actor, target_id=uid, action="UPDATE_USER_PROFILE",
                   session_id=session_id)
            return _result(_get_after(c, uid), "USER_UPDATED", "Profil user berhasil diperbarui.")

    def set_user_active(self, *, user_id: str, is_active: bool,
                        actor_id: str, session_id: str | None = None) -> dict[str, Any]:
        uid = _valid_uuid(user_id)
        if type(is_active) is not bool:
            raise C1InvalidInput("INVALID_IS_ACTIVE")
        actor = _actor(actor_id, uid, self_disable=not is_active)
        _require_disposable_target(uid)
        with _write_conn() as c:
            _authorize_locked(c, actor_id=actor, session_id=session_id)
            if _get_locked(c, uid) is None:
                return _result(None, "USER_STATUS_UPDATED", "")
            c.execute(f"""UPDATE ca_identity.user_account SET is_active=%s,
                updated_at={NOW_SQL} WHERE user_id=%s::uuid""", (is_active, uid))
            if not is_active:
                c.execute(f"""UPDATE ca_identity.user_session
                    SET revoked_at={NOW_SQL}, revoked_reason='USER_DEACTIVATED'
                    WHERE user_id=%s::uuid AND revoked_at IS NULL""", (uid,))
            _audit(c, actor_id=actor, target_id=uid, action="SET_USER_ACTIVE",
                   session_id=session_id)
            return _result(_get_after(c, uid), "USER_STATUS_UPDATED", "Status user berhasil diperbarui.")

    def unlock_user(self, *, user_id: str, actor_id: str,
                    session_id: str | None = None) -> dict[str, Any]:
        uid = _valid_uuid(user_id)
        actor = _actor(actor_id, uid)
        _require_disposable_target(uid)
        with _write_conn() as c:
            _authorize_locked(c, actor_id=actor, session_id=session_id)
            if _get_locked(c, uid) is None:
                return _result(None, "USER_UNLOCKED", "")
            c.execute(f"""UPDATE ca_identity.user_account SET
                is_locked=FALSE, failed_login_count=0, locked_at=NULL,
                lock_reason=NULL, last_failed_login_at=NULL, updated_at={NOW_SQL}
                WHERE user_id=%s::uuid""", (uid,))
            _audit(c, actor_id=actor, target_id=uid, action="UNLOCK_USER",
                   session_id=session_id)
            return _result(_get_after(c, uid), "USER_UNLOCKED", "Account berhasil di-unlock.")


pg_management_writes = ManagementPgWriteAdapter()
