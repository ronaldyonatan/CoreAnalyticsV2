"""PostgreSQL workspace for Enterprise Architecture."""
import os
from io import BytesIO
from json import dumps, loads

from flask import Blueprint, jsonify, request, send_file
from psycopg import Error
from psycopg.types.json import Jsonb

from app.services.identity_pg_connection import identity_connect
from app.services.session_security import SESSION_COOKIE, current_session, valid_csrf
from app.services.ea_invitation_queue import enqueue
from app.services.ea_narrative_security import safe_narrative
from app.services.ea_meeting_actions import approve_action, valid_workspace_actions
from app.services.ea_task_details import MAX_UPLOAD, attachment_changes, save_attachments, valid_task_details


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


def _valid_meeting_presentations(state, old_state):
    previous_workspaces = old_state.get('projectWorkspaces', {})
    for project_id, workspace in state.get('projectWorkspaces', {}).items():
        old_workspace = previous_workspaces.get(project_id, {})
        old_records = {record.get('id'): record for record in old_workspace.get('records', []) if isinstance(record, dict)} if isinstance(old_workspace, dict) else {}
        for record in workspace.get('records', []):
            if not isinstance(record, dict):
                continue
            html = record.get('presentationHtml')
            text = record.get('presentationText')
            if text is not None and not isinstance(text, str):
                return False
            if html is not None and (not isinstance(html, str) or (html != old_records.get(record.get('id'), {}).get('presentationHtml') and not safe_narrative(html))):
                return False
    return True


def _reply(status=200, **body):
    response = jsonify(body)
    response.headers["Cache-Control"] = "no-store"
    return response, status


def _session_user():
    if not request.cookies.get(SESSION_COOKIE, "").startswith("pg."):
        return None
    session = current_session()
    return session.get("user_id") if session else None


def _membership(cursor, user_id, *, project=False):
    # EA is one shared document. A group may narrow navigation, never add members or edit rights.
    cursor.execute("""
        SELECT w.can_edit FROM ca_ea.workspace_member w
        WHERE w.user_id=%s AND EXISTS (
            SELECT FROM ca_identity.user_group_member gm
            JOIN ca_identity.user_group g ON g.group_id=gm.group_id AND g.is_active
            JOIN ca_identity.group_menu_access a ON a.group_id=g.group_id AND a.can_view
            JOIN ca_identity.menu m ON m.menu_id=a.menu_id AND m.is_active
            WHERE gm.user_id=w.user_id AND m.route_key IN ('ea_renstra','ea_kpi','ea_annual','ea_project_management')
              AND (NOT %s OR m.route_key='ea_project_management')
        )""", (user_id, project))
    return cursor.fetchone()


PRESENTATIONS = (os.getenv('STUDIO_PARQUET_STORAGE', 'local'), os.getenv('STUDIO_PRESENTATION_DESIGNER')) in (
    ('local','YES_LOCAL_ONLY'), ('oss','oss'))
if PRESENTATIONS:
    from app.services import presentation_designer
    presentation_designer.register(enterprise_architecture_bp, _session_user, _membership, _reply)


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

            uploads = {}
            if request.mimetype == 'multipart/form-data':
                request.max_content_length = MAX_STATE_BYTES + MAX_UPLOAD + 256 * 1024
                request.max_form_parts = 101
                parts = request.files
                if 'workspace' not in parts or any(len(parts.getlist(k)) != 1 for k in parts):
                    return _reply(400, code='EA_ATTACHMENT_INVALID')
                raw = parts['workspace'].read(MAX_STATE_BYTES + 1)
                if len(raw) > MAX_STATE_BYTES:
                    return _reply(413, code='EA_STATE_TOO_LARGE')
                try:
                    payload = loads(raw)
                except (ValueError, RecursionError):
                    return _reply(400, code='EA_INVALID_STATE')
                uploads = {k: parts[k] for k in parts if k != 'workspace'}
            else:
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
            if not valid_task_details(state):
                return _reply(400, code='EA_TASK_DETAILS_INVALID')
            try:
                changes = attachment_changes(state, old_state, uploads)
            except ValueError:
                return _reply(400, code='EA_ATTACHMENT_INVALID')
            if not valid_workspace_actions(state, old_state):
                return _reply(400, code='EA_MEETING_ACTION_INVALID')
            if PRESENTATIONS and not presentation_designer.valid_links(cursor, user_id, state, old_state, _membership):
                return _reply(403, code='EA_PRESENTATION_ACCESS')
            if not _valid_meeting_presentations(state, old_state):
                return _reply(400, code='EA_NARRATIVE_UNSAFE')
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
            save_attachments(cursor, WORKSPACE_ID, user_id, changes)
            return _reply(success=True, revision=row[0], updatedAt=row[1].isoformat())
    except (RuntimeError, Error):
        return _reply(503, code="EA_UNAVAILABLE")


@enterprise_architecture_bp.get('/task-files/<uuid:file_id>')
def download_task_file(file_id):
    try:
        user_id = _session_user()
        if not user_id:
            return _reply(401, code='EA_SESSION_REQUIRED')
        with identity_connect(application_name='coreanalytics_ea') as conn, conn.cursor() as cursor:
            if _membership(cursor, user_id, project=True) is None:
                return _reply(403, code='EA_ACCESS_DENIED')
            cursor.execute('SELECT filename, contents FROM ca_ea.task_file WHERE workspace_id = %s AND id = %s',
                           (WORKSPACE_ID, file_id))
            row = cursor.fetchone()
            if not row:
                return _reply(404, code='EA_ATTACHMENT_NOT_FOUND')
            response = send_file(BytesIO(row[1]), mimetype='application/octet-stream',
                                 as_attachment=True, download_name=row[0])
            response.headers['Cache-Control'] = 'private, no-store'
            response.headers['X-Content-Type-Options'] = 'nosniff'
            return response
    except (RuntimeError, Error):
        return _reply(503, code='EA_UNAVAILABLE')


@enterprise_architecture_bp.post('/meeting-actions/approve')
def approve_meeting_action():
    if not valid_csrf(): return _reply(403, code='EA_CSRF_INVALID')
    try:
        user_id=_session_user()
        if not user_id: return _reply(401,code='EA_SESSION_REQUIRED')
        request.max_content_length=4096
        payload=request.get_json(silent=True)
        if not isinstance(payload,dict) or set(payload)!={'projectId','meetingId','actionId','revision'} or type(payload['revision']) is not int or any(not isinstance(payload[key],str) or not payload[key] or len(payload[key])>200 for key in ('projectId','meetingId','actionId')):
            return _reply(400,code='EA_INVALID_STATE')
        with identity_connect(application_name='coreanalytics_ea_approval') as conn, conn.cursor() as cursor:
            cursor.execute('SET TRANSACTION READ WRITE')
            if _membership(cursor, user_id, project=True) is None: return _reply(403,code='EA_ACCESS_DENIED')
            cursor.execute('SELECT revision,state FROM ca_ea.workspace WHERE id=%s FOR UPDATE',(WORKSPACE_ID,))
            row=cursor.fetchone()
            if not row or row[0]!=payload['revision']: return _reply(409,code='EA_REVISION_CONFLICT')
            state=row[1]
            try: task_id=approve_action(state,payload['projectId'],payload['meetingId'],payload['actionId'],user_id)
            except PermissionError: return _reply(403,code='EA_ACTION_FORBIDDEN')
            except (ValueError,KeyError,TypeError): return _reply(400,code='EA_MEETING_ACTION_INVALID')
            if len(dumps(state,allow_nan=False).encode('utf-8')) > MAX_STATE_BYTES: return _reply(413,code='EA_STATE_TOO_LARGE')
            cursor.execute('UPDATE ca_ea.workspace SET revision=revision+1,state=%s,updated_by=%s,updated_at=clock_timestamp() WHERE id=%s RETURNING revision',(Jsonb(state),user_id,WORKSPACE_ID))
            return _reply(success=True,revision=cursor.fetchone()[0],state=state,taskId=task_id)
    except (RuntimeError, Error): return _reply(503,code='EA_UNAVAILABLE')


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
            if _membership(cursor, user_id, project=True) is None:
                return _reply(403, code='EA_ACCESS_DENIED')
            cursor.execute('SELECT recipient, state, error_code, sent_at FROM ca_ea.meeting_invitation WHERE meeting_id = %s ORDER BY recipient', (meeting_id,))
            rows = cursor.fetchall()
        return _reply(success=True, items=[{'email': row[0], 'state': row[1], 'error': row[2], 'sentAt': row[3].isoformat() if row[3] else None} for row in rows])
    except (RuntimeError, Error):
        return _reply(503, code='EA_UNAVAILABLE')
