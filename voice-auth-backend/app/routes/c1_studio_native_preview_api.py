"""Opt-in isolated session-authenticated native metadata preview (NO provider cutover)."""
from __future__ import annotations
import hashlib
import hmac
import os
from pathlib import Path
import stat
import time
import uuid
from flask import Blueprint, jsonify, request
from app.services.session_security import current_session
from app.services.auth_service import get_user_access_profile
from app.services.identity_pg_connection import identity_connect
from app.services.identity_pg_repository import identity_pg

c1_studio_native_preview_bp = Blueprint(
    'c1_studio_native_preview', __name__, url_prefix='/api/studio/native-preview')
_TYPES = frozenset({'CONNECTION','DATASET','PIPELINE','CHART','SCHEDULE','DASHBOARD'})


def _respond(data, status=200):
    response = jsonify(data)
    response.status_code = status
    response.headers['Cache-Control'] = 'no-store'
    response.headers['X-Content-Type-Options'] = 'nosniff'
    return response


def _key():
    file_path = os.environ.get('C1_STUDIO_PREVIEW_KEY_FILE', '')
    if not file_path:
        raise RuntimeError('PREVIEW_KEY_NOT_CONFIGURED')
    path = Path(file_path)
    if path.is_symlink():
        raise RuntimeError('PREVIEW_KEY_SYMLINK')
    file_stat = path.stat()
    if not stat.S_ISREG(file_stat.st_mode) or file_stat.st_mode & 0o077:
        raise RuntimeError('PREVIEW_KEY_PERMISSIONS')
    raw = path.read_bytes().strip()
    if len(raw) != 64:
        raise RuntimeError('PREVIEW_KEY_INVALID')
    return bytes.fromhex(raw.decode('ascii'))


def _principal():
    token = request.cookies.get('core_session', '')
    session = current_session()
    if not session or not session.get('user_id'):
        return None, 401
    actor = str(uuid.UUID(str(session['user_id'])))
    profile = get_user_access_profile(actor, backend=identity_pg) if token.startswith('pg.') else get_user_access_profile(actor)
    menus = profile.get('menus', []) if isinstance(profile, dict) else []
    from app.services.studio_menu_access import studio_request_allowed
    if token.startswith('pg.'):
        if not studio_request_allowed(menus):
            return None, 403
    elif 'data_studio' not in {str(m.get('route_key','')).lower() for m in menus if isinstance(m, dict)}:
        return None, 403
    return actor, 200


def _catalog(kind, object_id=None):
    if os.environ.get('C1_STUDIO_NATIVE_PREVIEW_ENABLED') != 'YES_LOCAL_ONLY':
        return _respond({'success':False,'code':'C1_NATIVE_PREVIEW_DISABLED'}, 503)
    # No client-supplied actor, owner, privileges or version parameters.
    if request.args:
        return _respond({'success':False,'code':'UNKNOWN_QUERY_PARAMETERS'}, 400)
    if kind not in _TYPES:
        return _respond({'success':False,'code':'INVALID_OBJECT_TYPE'}, 400)
    try:
        actor, status = _principal()
        if status != 200:
            return _respond({'success':False,'code':'AUTH_REQUIRED' if status==401 else 'ACCESS_DENIED'}, status)
        epoch = int(time.time())
        nonce = str(uuid.uuid4())
        oid = str(object_id) if object_id is not None else '*'
        msg = f'{actor}|{kind}|{oid}|{epoch}|{nonce}'.encode('utf-8')
        signature = hmac.new(_key(), msg, hashlib.sha256).hexdigest()
        with identity_connect(application_name='c1_studio_native_shadow_preview') as conn:
            with conn.cursor() as cur:
                cur.execute('''SELECT ca_studio.c1_native_preview_read(
                    %s::uuid,%s::text,%s::uuid,%s::bigint,%s::uuid,%s::text)
                    ''', (actor,kind,str(object_id) if object_id else None,epoch,nonce,signature))
                result = cur.fetchone()[0]
        if not isinstance(result,dict) or result.get('success') is not True:
            return _respond({'success':False,'code':'C1_NATIVE_PREVIEW_ACCESS_DENIED'}, 403)
        return _respond(result)
    except (ValueError, TypeError):
        return _respond({'success':False,'code':'C1_NATIVE_PREVIEW_INVALID_INPUT'},400)
    except Exception:
        return _respond({'success':False,'code':'C1_NATIVE_PREVIEW_UNAVAILABLE'},503)


@c1_studio_native_preview_bp.get('/catalog/<kind>')
def list_native_catalog(kind):
    return _catalog(kind)


@c1_studio_native_preview_bp.get('/catalog/<kind>/<uuid:object_id>')
def detail_native_catalog(kind,object_id):
    return _catalog(kind,object_id)
