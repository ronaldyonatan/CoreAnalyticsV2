"""Authenticated user appearance; own profile or user-management edit access."""
import base64
import binascii
import os
import re
import struct
from flask import Blueprint, jsonify, request
from app.services.session_security import current_session, valid_csrf
from app.services.identity_pg_connection import identity_connect

user_appearance_bp=Blueprint('user_appearance',__name__,url_prefix='/api/user-appearance')

@user_appearance_bp.get('/<uuid:user_id>')
def read_avatar(user_id):
    if not current_session(): return jsonify(success=False,code='AUTH_REQUIRED'),401
    try:
        with identity_connect(application_name='user_appearance_read') as conn:
            row=conn.execute('SELECT color,png FROM ca_identity.user_avatar WHERE user_id=%s',(user_id,)).fetchone()
        return jsonify(success=True,data={'color':row[0],'image':base64.b64encode(row[1]).decode('ascii') if row[1] else None} if row else None)
    except Exception:
        return jsonify(success=False,code='AVATAR_READ_FAILED'),503

@user_appearance_bp.patch('/<uuid:user_id>')
def update_avatar(user_id):
    if os.getenv('CORE_USER_AVATAR_LOCAL')!='YES_LOCAL_ONLY': return jsonify(success=False,code='AVATAR_WRITE_DISABLED'),503
    session=current_session()
    if not session or not session.get('user_id') or not session.get('session_id'): return jsonify(success=False,code='AUTH_REQUIRED'),401
    if not valid_csrf(): return jsonify(success=False,code='CSRF_ORIGIN_REJECTED'),403
    from app.services.management_pg_authorization import can_edit_user_management
    from app.services.management_pg_write_repository import _authorize_locked, _audit
    from app.services.identity_pg_repository import _connect
    is_self=str(session['user_id']).lower()==str(user_id).lower()
    if not is_self and not can_edit_user_management(str(session['user_id'])): return jsonify(success=False,code='MANAGEMENT_ACCESS_DENIED'),403
    body=request.get_json(silent=True)
    if not isinstance(body,dict) or set(body)!={'color','image'} or not isinstance(body['color'],str) or not re.fullmatch(r'#[0-9a-fA-F]{6}',body['color']): return jsonify(success=False,code='AVATAR_INVALID'),400
    image=body['image']
    if image is not None:
        try:
            if not isinstance(image,str) or len(image)>350000: raise ValueError()
            image=base64.b64decode(image,validate=True)
            if len(image)>262144 or len(image)<45 or image[:8]!=b'\x89PNG\r\n\x1a\n' or image[12:16]!=b'IHDR' or image[-12:]!=b'\x00\x00\x00\x00IEND\xaeB`\x82': raise ValueError()
            width,height=struct.unpack('>II',image[16:24])
            if not 1<=width<=256 or not 1<=height<=256: raise ValueError()
        except (ValueError,binascii.Error,struct.error): return jsonify(success=False,code='AVATAR_INVALID'),400
    try:
        with _connect(write=True) as conn:
            actor=str(session['user_id']);sid=str(session['session_id'])
            if is_self:
                row=conn.execute("""SELECT s.session_id FROM ca_identity.user_session s JOIN ca_identity.user_account u ON u.user_id=s.user_id
                    WHERE s.session_id=%s::uuid AND s.user_id=%s::uuid AND s.revoked_at IS NULL
                    AND s.expires_at > (clock_timestamp() AT TIME ZONE 'Asia/Jakarta') AND u.is_active AND NOT u.is_locked
                    FOR NO KEY UPDATE OF s,u""", (sid,actor)).fetchone()
                if not row: return jsonify(success=False,code='SESSION_INVALID'),401
            else:
                _authorize_locked(conn,actor_id=actor,session_id=sid)
            conn.execute('INSERT INTO ca_identity.user_avatar(user_id,color,png) VALUES(%s,%s,%s) ON CONFLICT(user_id) DO UPDATE SET color=excluded.color,png=excluded.png,updated_at=now()', (user_id,body['color'].lower(),image))
            _audit(conn,actor_id=actor,target_id=str(user_id),action='UPDATE_USER_AVATAR',session_id=sid)
        return jsonify(success=True)
    except Exception:
        return jsonify(success=False,code='AVATAR_UPDATE_FAILED'),503
