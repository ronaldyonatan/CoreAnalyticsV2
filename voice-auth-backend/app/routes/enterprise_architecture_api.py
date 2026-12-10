"""PostgreSQL workspace for Enterprise Architecture."""
from json import dumps

from flask import Blueprint, jsonify, request
from psycopg import Error
from psycopg.types.json import Jsonb

from app.services.identity_pg_connection import identity_connect
from app.services.session_security import SESSION_COOKIE, current_session, valid_csrf
from app.services.ea_invitation_queue import enqueue
from app.services.ea_narrative_security import safe_narrative


enterprise_architecture_bp = Blueprint("enterprise_architecture", __name__, url_prefix="/api/enterprise-architecture")
WORKSPACE_ID = "enterprise"
MAX_STATE_BYTES = 8 * 1024 * 1024
LIST_FIELDS = ("plans", "kpis", "activities", "cascade", "published")
MAP_FIELDS = ("templates", "templateDrafts", "regular", "manual", "unitRows", "projectTasks", "projectWorkspaces")


def _valid_state(state):
    if not isinstance(state, dict) or any(not isinstance(state.get(key), list) for key in LIST_FIELDS):
        return False
    if any(not isinstance(state.get(key, {}), dict) for key in MAP_FIELDS):
        return False
    if any(key not in state for key in ("templates", "regular", "manual", "unitRows")):
        return False
    if any(not isinstance(row, dict) or not isinstance(row.get("id"), str)
           for key in LIST_FIELDS[:-1] for row in state[key]):
        return False
    independent = state.get("independentProjects", [])
    if not isinstance(independent, list) or any(not isinstance(item, dict) or not isinstance(item.get("id"), str) for item in independent):
        return False
    independent_ids = [item["id"] for item in independent]
    if len(independent_ids) != len(set(independent_ids)) or set(independent_ids) & {item["id"] for item in state["activities"]}:
        return False
    if any(not isinstance(activity.get(key), list)
           for activity in [*state["activities"], *independent] for key in ("roles", "budget")):
        return False
    if any(not isinstance(tasks, list) for tasks in state.get("projectTasks", {}).values()):
        return False
    if any(not isinstance(detail, dict) or not isinstance(detail.get("records"), list)
           for detail in state.get("projectWorkspaces", {}).values()):
        return False
    start = state.get("renstraStart", 2027)
    return type(start) is int and 2000 <= start <= 2096


def _reply(status=200, **body):
    response = jsonify(body)
    response.headers["Cache-Control"] = "no-store"
    return response, status


def _session_user():
    if not request.cookies.get(SESSION_COOKIE, "").startswith("pg."):
        return None
    session = current_session()
    return session.get("user_id") if session else None


def _membership(cursor, user_id):
    cursor.execute("SELECT can_edit FROM ca_ea.workspace_member WHERE user_id = %s", (user_id,))
    return cursor.fetchone()


@enterprise_architecture_bp.get("/access")
def access():
    try:
        user_id = _session_user()
        if not user_id:
            return _reply(401, code="EA_SESSION_REQUIRED")
        with identity_connect(application_name="coreanalytics_ea") as conn, conn.cursor() as cursor:
            membership = _membership(cursor, user_id)
            if membership is None:
                return _reply(403, code="EA_ACCESS_DENIED")
        return _reply(success=True, canEdit=membership[0])
    except (RuntimeError, Error):
        return _reply(503, code="EA_UNAVAILABLE")


@enterprise_architecture_bp.route("/workspace", methods=["GET", "PUT"])
def workspace():
    write = request.method == "PUT"
    if write and not valid_csrf():
        return _reply(403, code="EA_CSRF_INVALID")
    try:
        user_id = _session_user()
        if not user_id:
            return _reply(401, code="EA_SESSION_REQUIRED")
        with identity_connect(application_name="coreanalytics_ea") as conn, conn.cursor() as cursor:
            if write:
                cursor.execute("SET TRANSACTION READ WRITE")
            membership = _membership(cursor, user_id)
            if membership is None or (write and not membership[0]):
                return _reply(403, code="EA_ACCESS_DENIED")
            if not write:
                cursor.execute("SELECT revision, state, updated_at FROM ca_ea.workspace WHERE id = %s", (WORKSPACE_ID,))
                row = cursor.fetchone()
                return _reply(success=True, revision=row[0] if row else 0, state=row[1] if row else None,
                              updatedAt=row[2].isoformat() if row else None, canEdit=membership[0])

            request.max_content_length = MAX_STATE_BYTES
            payload = request.get_json(silent=True)
            if not isinstance(payload, dict):
                return _reply(400, code="EA_INVALID_STATE")
            revision, state = payload.get("revision"), payload.get("state")
            if type(revision) is not int or not 0 <= revision < 2_147_483_647 or not _valid_state(state):
                return _reply(400, code="EA_INVALID_STATE")
            try:
                encoded = dumps(state, allow_nan=False)
            except (ValueError, RecursionError):
                return _reply(400, code="EA_INVALID_STATE")
            if len(encoded.encode("utf-8")) > MAX_STATE_BYTES:
                return _reply(413, code="EA_STATE_TOO_LARGE")
            cursor.execute("SELECT revision, state FROM ca_ea.workspace WHERE id = %s FOR UPDATE", (WORKSPACE_ID,))
            previous = cursor.fetchone()
            if (previous is None and revision != 0) or (previous is not None and previous[0] != revision):
                return _reply(409, code="EA_REVISION_CONFLICT")
            old_state = previous[1] if previous else {}
            old_activities = {item.get('id'): item for key in ('activities', 'independentProjects') for item in old_state.get(key, []) if isinstance(item, dict)}
            for item in [*state['activities'], *state.get('independentProjects', [])]:
                html = item.get('notesHtml')
                old_html = old_activities.get(item.get('id'), {}).get('notesHtml')
                if html is not None and html != old_html and not safe_narrative(html):
                    return _reply(400, code='EA_NARRATIVE_UNSAFE')
            try:
                enqueue(cursor, previous[1] if previous else None, state)
            except (ValueError, TypeError, AttributeError):
                conn.rollback()
                return _reply(400, code="EA_INVITATION_INVALID")
            if revision == 0:
                cursor.execute("""
                    INSERT INTO ca_ea.workspace (id, revision, state, updated_by)
                    VALUES (%s, 1, %s, %s)
                    ON CONFLICT (id) DO NOTHING RETURNING revision, updated_at
                """, (WORKSPACE_ID, Jsonb(state), user_id))
            else:
                cursor.execute("""
                    UPDATE ca_ea.workspace SET revision = revision + 1, state = %s,
                        updated_by = %s, updated_at = clock_timestamp()
                    WHERE id = %s AND revision = %s RETURNING revision, updated_at
                """, (Jsonb(state), user_id, WORKSPACE_ID, revision))
            row = cursor.fetchone()
            if not row:
                conn.rollback()
                return _reply(409, code="EA_REVISION_CONFLICT")
            return _reply(success=True, revision=row[0], updatedAt=row[1].isoformat())
    except (RuntimeError, Error):
        return _reply(503, code="EA_UNAVAILABLE")


@enterprise_architecture_bp.get('/meeting-invitations')
def invitation_status():
    try:
        user_id = _session_user()
        if not user_id:
            return _reply(401, code='EA_SESSION_REQUIRED')
        meeting_id = request.args.get('meeting', '')
        if not meeting_id or len(meeting_id) > 200:
            return _reply(400, code='EA_INVITATION_INVALID')
        with identity_connect(application_name='ea_invitation_status') as conn, conn.cursor() as cursor:
            if _membership(cursor, user_id) is None:
                return _reply(403, code='EA_ACCESS_DENIED')
            cursor.execute('SELECT recipient, state, error_code, sent_at FROM ca_ea.meeting_invitation WHERE meeting_id = %s ORDER BY recipient', (meeting_id,))
            rows = cursor.fetchall()
        return _reply(success=True, items=[{'email': row[0], 'state': row[1], 'error': row[2], 'sentAt': row[3].isoformat() if row[3] else None} for row in rows])
    except (RuntimeError, Error):
        return _reply(503, code='EA_UNAVAILABLE')
