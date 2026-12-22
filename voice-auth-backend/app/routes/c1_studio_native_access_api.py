"""Opt-in native trial endpoint for PostgreSQL ownership and sharing."""
import hashlib
import hmac
import json
import os
import time
import uuid

from flask import Blueprint, request

from app.routes.c1_studio_native_preview_api import _TYPES, _key, _principal, _respond
from app.services.identity_pg_connection import identity_connect
from app.services.session_security import valid_csrf

native_access_bp = Blueprint("c1_studio_native_access", __name__)


@native_access_bp.post("/api/studio/native-preview/access/<kind>/<uuid:object_id>")
def change_access(kind, object_id):
    if os.environ.get("C1_STUDIO_NATIVE_ACCESS_ENABLED") != "YES_LOCAL_ONLY":
        return _respond({"success": False, "code": "NATIVE_ACCESS_DISABLED"}, 503)
    try:
        actor, status = _principal()
        if status != 200:
            return _respond({"success": False, "code": "ACCESS_DENIED"}, status)
        if not valid_csrf():
            return _respond({"success": False, "code": "CSRF_REQUIRED"}, 403)
        if request.content_length is None or request.content_length > 1024:
            return _respond({"success": False, "code": "INVALID_COMMAND_SIZE"}, 400)
        command = request.get_json(silent=True)
        if kind not in _TYPES or request.args or not isinstance(command, dict):
            raise ValueError
        action = command.get("action")
        fields = {"action", "principal_id", "principal_type"}
        if action == "TRANSFER" and kind in ("CONNECTION", "DATASET"):
            fields.add("expected_owner_id")
            command["expected_owner_id"] = str(uuid.UUID(str(command.get("expected_owner_id"))))
            if command["expected_owner_id"] == str(command.get("principal_id")):
                raise ValueError
        if action == "SHARE":
            fields.add("access_role")
        if set(command) != fields or action not in ("SHARE", "REVOKE", "TRANSFER"):
            raise ValueError
        if command["principal_type"] not in ("USER", "GROUP"):
            raise ValueError
        if action == "TRANSFER" and command["principal_type"] != "USER":
            raise ValueError
        if action == "SHARE" and command["access_role"] not in ("VIEWER", "EDITOR"):
            raise ValueError
        command["principal_id"] = str(uuid.UUID(str(command["principal_id"])))
    except (ValueError, TypeError):
        return _respond({"success": False, "code": "INVALID_ACCESS_COMMAND"}, 400)
    except Exception:
        return _respond({"success": False, "code": "NATIVE_ACCESS_UNAVAILABLE"}, 503)

    payload = json.dumps(command, sort_keys=True, separators=(",", ":"))
    epoch = int(time.time())
    nonce = uuid.uuid4()
    message = f"studio-access-v1|{actor}|{kind}|{object_id}|{epoch}|{nonce}|{payload}"
    try:
        signature = hmac.new(_key(), message.encode(), hashlib.sha256).hexdigest()
        with identity_connect(application_name="c1_studio_native_access") as conn:
            conn.execute("SET TRANSACTION READ WRITE")
            result = conn.execute(
                "SELECT ca_studio.c1_native_change_access(%s::uuid,%s,%s::uuid,%s::bigint,%s::uuid,%s,%s)",
                (actor, kind, object_id, epoch, nonce, payload, signature),
            ).fetchone()
            allowed = result[0]
    except Exception:
        return _respond({"success": False, "code": "NATIVE_ACCESS_UNAVAILABLE"}, 503)
    if not allowed:
        return _respond({"success": False, "code": "ACCESS_DENIED"}, 403)
    return _respond({"success": True})


@native_access_bp.get("/api/studio/native-preview/history/<kind>/<uuid:object_id>")
def object_history(kind, object_id):
    if os.environ.get("C1_STUDIO_NATIVE_ACCESS_ENABLED") != "YES_LOCAL_ONLY":
        return _respond({"success": False, "code": "NATIVE_ACCESS_DISABLED"}, 503)
    if kind not in _TYPES or request.args:
        return _respond({"success": False, "code": "INVALID_HISTORY_REQUEST"}, 400)
    try:
        actor, status = _principal()
        if status != 200:
            return _respond({"success": False, "code": "ACCESS_DENIED"}, status)
        epoch, nonce = int(time.time()), uuid.uuid4()
        signature = hmac.new(
            _key(), f"{actor}|{kind}|{object_id}|{epoch}|{nonce}".encode(), hashlib.sha256
        ).hexdigest()
        with identity_connect(application_name="c1_studio_native_history") as conn:
            row = conn.execute(
                "SELECT ca_studio.c1_native_object_history(%s::uuid,%s,%s::uuid,%s::bigint,%s::uuid,%s)",
                (actor, kind, object_id, epoch, nonce, signature),
            ).fetchone()
        if row[0] is None:
            return _respond({"success": False, "code": "ACCESS_DENIED"}, 403)
        return _respond({"success": True, "data": row[0]})
    except Exception:
        return _respond({"success": False, "code": "NATIVE_HISTORY_UNAVAILABLE"}, 503)
