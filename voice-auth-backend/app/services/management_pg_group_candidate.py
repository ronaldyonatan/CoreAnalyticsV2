"""Dormant PostgreSQL Group Management candidate for isolated C1 TEST only.

No HTTP wiring. No BEAM fallback. Never use on production databases.
The caller MUST provide actor_id and session_id obtained from an already
validated PostgreSQL browser session, NOT from request JSON/headers.
"""
from __future__ import annotations

import json
import os
import re
from contextlib import contextmanager
from uuid import UUID

# Shared by the installed authorization-barrier triggers.
_LOCK_KEY = (130014, 1)
_NOW = "(clock_timestamp() AT TIME ZONE 'Asia/Jakarta')"
_CODE = re.compile(r"^[A-Z0-9_]{1,50}$")


class GroupCandidateDisabled(RuntimeError):
    pass


class GroupCandidateDenied(PermissionError):
    pass


class GroupCandidateInvalid(ValueError):
    pass


def _uuid(value: str) -> str:
    try:
        parsed = UUID(str(value))
    except (ValueError, TypeError, AttributeError):
        raise GroupCandidateInvalid("INVALID_UUID") from None
    if parsed.version is None:
        raise GroupCandidateInvalid("INVALID_UUID")
    return str(parsed)


def _ids(values: list[str], *, kind: str) -> list[str]:
    if not isinstance(values, list):
        raise GroupCandidateInvalid(f"INVALID_{kind}_IDS")
    if len(values) > 10000:
        raise GroupCandidateInvalid(f"TOO_MANY_{kind}_IDS")
    return list(dict.fromkeys(_uuid(v) for v in values))


def _group_code(value: str) -> str:
    code = str(value or "").strip().upper()
    if not _CODE.fullmatch(code):
        raise GroupCandidateInvalid("GROUP_CODE_INVALID")
    return code


def _group_name(value: str) -> str:
    name = str(value or "").strip()
    if not name:
        raise GroupCandidateInvalid("GROUP_NAME_REQUIRED")
    if len(name) > 200:
        raise GroupCandidateInvalid("GROUP_NAME_TOO_LONG")
    return name


def _description(value: str) -> str:
    desc = str(value or "").strip()
    if len(desc) > 2000:
        raise GroupCandidateInvalid("DESCRIPTION_TOO_LONG")
    return desc


def _candidate_enabled() -> bool:
    """Dedicated, explicit opt-in; not coupled to existing production C1 flags."""
    return (
        os.getenv("CORE_C1_GROUP_CANDIDATE") == "YES_LOCAL_TEST_ONLY"
        and os.getenv("CORE_C1_GROUP_PG_HOST") in ("127.0.0.1", "localhost", "::1")
        and os.getenv("CORE_C1_GROUP_PG_DATABASE") in ("coreanalytics_c1_test", "coreanalytics_c1_migration_test")
        and bool(os.getenv("CORE_C1_GROUP_PG_USER"))
        and bool(os.getenv("CORE_C1_GROUP_PG_PASSWORD"))
    )


@contextmanager
def _connection():
    if not _candidate_enabled():
        raise GroupCandidateDisabled("C1_GROUP_CANDIDATE_DISABLED")
    import psycopg
    from psycopg.rows import dict_row

    with psycopg.connect(
        host=os.environ["CORE_C1_GROUP_PG_HOST"],
        port=int(os.getenv("CORE_C1_GROUP_PG_PORT", "5432")),
        dbname=os.environ["CORE_C1_GROUP_PG_DATABASE"],
        user=os.environ["CORE_C1_GROUP_PG_USER"],
        password=os.environ["CORE_C1_GROUP_PG_PASSWORD"],
        row_factory=dict_row,
        connect_timeout=5,
        options="-c statement_timeout=10000 -c lock_timeout=3000",
    ) as conn:
        # Never allow the runtime connection to silently point at another DB.
        row = conn.execute("SELECT current_database() AS db, current_user AS role").fetchone()
        if row["db"] != os.environ["CORE_C1_GROUP_PG_DATABASE"]:
            raise GroupCandidateDisabled("C1_GROUP_WRONG_DATABASE")
        # Do not allow the administrative superuser to be used as a write adapter.
        role = conn.execute("SELECT rolsuper FROM pg_roles WHERE rolname=current_user").fetchone()
        if not role or role["rolsuper"]:
            raise GroupCandidateDisabled("C1_GROUP_SUPERUSER_FORBIDDEN")
        yield conn  # psycopg context commits only on successful exit.


def _permission(c, actor: str) -> bool:
    return bool(c.execute("""
        SELECT EXISTS (
            SELECT 1 FROM ca_identity.user_group_member ug
            JOIN ca_identity.user_group g ON g.group_id=ug.group_id AND g.is_active
            JOIN ca_identity.group_menu_access gm ON gm.group_id=g.group_id
            JOIN ca_identity.menu m ON m.menu_id=gm.menu_id AND m.is_active
            WHERE ug.user_id=%s::uuid AND m.menu_code='GROUP_MANAGEMENT'
              AND gm.can_view AND gm.can_edit
        ) AS allowed
    """, (actor,)).fetchone()["allowed"])


def _authorize(c, actor_id: str, session_id: str) -> str:
    actor, sid = _uuid(actor_id), _uuid(session_id)
    # EXCLUSIVE lock first; the installed write triggers reacquire it safely.
    # A shared lock followed by an exclusive upgrade can deadlock under concurrency.
    c.execute("SELECT pg_advisory_xact_lock(%s, %s)", _LOCK_KEY)
    active = c.execute("""
        SELECT 1 FROM ca_identity.user_account
        WHERE user_id=%s::uuid AND is_active AND NOT is_locked
        FOR NO KEY UPDATE
    """, (actor,)).fetchone()
    session = c.execute(f"""
        SELECT 1 FROM ca_identity.user_session
        WHERE session_id=%s::uuid AND user_id=%s::uuid
          AND revoked_at IS NULL AND expires_at > {_NOW}
        FOR NO KEY UPDATE
    """, (sid, actor)).fetchone()
    if not active or not session or not _permission(c, actor):
        raise GroupCandidateDenied("GROUP_MANAGEMENT_WRITE_DENIED")
    return actor


def _must_retain_permission(c, actor: str) -> None:
    # Recheck after changes so the actor cannot remove their own last grant.
    if not _permission(c, actor):
        raise GroupCandidateDenied("SELF_GROUP_PERMISSION_REMOVAL_DENIED")


def _audit(c, *, actor: str, session_id: str, action: str,
           target: str) -> None:
    c.execute("""
        INSERT INTO ca_identity.activity_event
            (user_id, session_id, activity_type, module, action,
             path, http_method, description, metadata)
        VALUES (%s::uuid, %s::uuid, 'MANAGEMENT', 'GROUP_MANAGEMENT', %s,
                NULL, NULL, 'Native PG C1 test group operation', %s::text)
    """, (actor, session_id, action, json.dumps({"target_id": target})))


def _group(c, gid: str):
    return c.execute("""
        SELECT group_id::text AS group_id, group_code, group_name, description,
               is_active, created_at, updated_at
        FROM ca_identity.user_group WHERE group_id=%s::uuid
    """, (gid,)).fetchone()


def _wrap(code: str, **fields) -> dict:
    return {"data": [{"success": True, "code": code, **fields}]}


def _absent(code: str) -> dict:
    return {"data": [{"success": False, "code": code}]}


class GroupCandidatePgAdapter:
    """Callable ONLY from trusted isolated test code, NOT an HTTP endpoint."""

    def create_group(self, *, group_code: str, group_name: str,
                     description: str = "", actor_id: str, session_id: str) -> dict:
        code, name, desc = _group_code(group_code), _group_name(group_name), _description(description)
        with _connection() as c:
            actor = _authorize(c, actor_id, session_id)
            try:
                row = c.execute(f"""
                    INSERT INTO ca_identity.user_group
                      (group_code, group_name, description, created_by)
                    VALUES (%s,%s,%s,%s) RETURNING group_id::text AS group_id
                """, (code, name, desc, actor)).fetchone()
            except Exception as exc:
                if getattr(exc, 'sqlstate', None) == '23505':
                    # Raising a domain exception ensures the failed PG transaction rolls back.
                    raise GroupCandidateInvalid("GROUP_CODE_EXISTS") from None
                raise
            group = _group(c, row["group_id"])
            _audit(c, actor=actor, session_id=session_id, action="CREATE_GROUP", target=row["group_id"])
            return _wrap("GROUP_CREATED", **group)

    def update_group(self, *, group_id: str, group_name: str,
                     description: str = "", actor_id: str, session_id: str) -> dict:
        gid, name, desc = _uuid(group_id), _group_name(group_name), _description(description)
        with _connection() as c:
            actor = _authorize(c, actor_id, session_id)
            row = c.execute(f"""
                UPDATE ca_identity.user_group
                SET group_name=%s, description=%s, updated_at={_NOW}, updated_by=%s
                WHERE group_id=%s::uuid RETURNING group_id
            """, (name, desc, actor, gid)).fetchone()
            if not row:
                return _absent("GROUP_NOT_FOUND")
            _audit(c, actor=actor, session_id=session_id, action="UPDATE_GROUP", target=gid)
            return _wrap("GROUP_UPDATED", **_group(c, gid))

    def set_group_active(self, *, group_id: str, is_active: bool,
                         actor_id: str, session_id: str) -> dict:
        gid = _uuid(group_id)
        if type(is_active) is not bool:
            raise GroupCandidateInvalid("INVALID_IS_ACTIVE")
        with _connection() as c:
            actor = _authorize(c, actor_id, session_id)
            row = c.execute(f"""
                UPDATE ca_identity.user_group
                SET is_active=%s, updated_at={_NOW}, updated_by=%s
                WHERE group_id=%s::uuid RETURNING group_id
            """, (is_active, actor, gid)).fetchone()
            if not row:
                return _absent("GROUP_NOT_FOUND")
            _must_retain_permission(c, actor)
            _audit(c, actor=actor, session_id=session_id, action="SET_GROUP_ACTIVE", target=gid)
            return _wrap("GROUP_STATUS_UPDATED", **_group(c, gid))

    def save_user_groups(self, *, user_id: str, group_ids: list[str],
                         actor_id: str, session_id: str) -> dict:
        uid, gids = _uuid(user_id), _ids(group_ids, kind="GROUP")
        with _connection() as c:
            actor = _authorize(c, actor_id, session_id)
            if not c.execute("SELECT 1 FROM ca_identity.user_account WHERE user_id=%s::uuid FOR NO KEY UPDATE", (uid,)).fetchone():
                return _absent("USER_NOT_FOUND")
            # Validate all referenced IDs before deleting anything.
            count = c.execute("""
                SELECT count(*) AS n FROM ca_identity.user_group
                WHERE group_id=ANY(%s::uuid[])
            """, (gids,)).fetchone()["n"]
            if count != len(gids):
                raise GroupCandidateInvalid("GROUP_NOT_FOUND")
            c.execute("""
                DELETE FROM ca_identity.user_group_member
                WHERE user_id=%s::uuid AND NOT (group_id=ANY(%s::uuid[]))
            """, (uid, gids))
            if gids:
                c.execute("""
                    INSERT INTO ca_identity.user_group_member (user_id, group_id, created_by)
                    SELECT %s::uuid, v.gid, %s FROM unnest(%s::uuid[]) AS v(gid)
                    ON CONFLICT (user_id, group_id) DO NOTHING
                """, (uid, actor, gids))
            _must_retain_permission(c, actor)
            _audit(c, actor=actor, session_id=session_id, action="SAVE_USER_GROUPS", target=uid)
            return _wrap("USER_GROUP_SAVED", user_id=uid, group_count=len(gids))

    def save_group_menus(self, *, group_id: str, menu_ids: list[str],
                         actor_id: str, session_id: str) -> dict:
        gid, mids = _uuid(group_id), _ids(menu_ids, kind="MENU")
        with _connection() as c:
            actor = _authorize(c, actor_id, session_id)
            if not _group(c, gid):
                return _absent("GROUP_NOT_FOUND")
            count = c.execute("""
                SELECT count(*) AS n FROM ca_identity.menu
                WHERE menu_id=ANY(%s::uuid[])
            """, (mids,)).fetchone()["n"]
            if count != len(mids):
                raise GroupCandidateInvalid("MENU_NOT_FOUND")
            c.execute("""
                DELETE FROM ca_identity.group_menu_access
                WHERE group_id=%s::uuid AND NOT (menu_id=ANY(%s::uuid[]))
            """, (gid, mids))
            if mids:
                # Existing permission rows retain can_create/edit/delete. New rows get
                # only can_view; never grant additional permissions implicitly.
                c.execute(f"""
                    INSERT INTO ca_identity.group_menu_access
                        (group_id, menu_id, can_view, created_by)
                    SELECT %s::uuid, v.mid, TRUE, %s FROM unnest(%s::uuid[]) AS v(mid)
                    ON CONFLICT (group_id, menu_id) DO UPDATE
                    SET can_view=TRUE, updated_at={_NOW}, updated_by=EXCLUDED.created_by
                """, (gid, actor, mids))
            _must_retain_permission(c, actor)
            _audit(c, actor=actor, session_id=session_id, action="SAVE_GROUP_MENUS", target=gid)
            return _wrap("GROUP_MENU_SAVED", group_id=gid, menu_count=len(mids))


pg_group_candidate = GroupCandidatePgAdapter()
