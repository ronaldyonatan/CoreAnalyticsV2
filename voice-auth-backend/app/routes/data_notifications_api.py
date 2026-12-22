from flask import Blueprint, request
from app.services import data_notifications as alerts
from app.services.session_security import current_session, valid_csrf
from app.routes.c1_studio_native_preview_api import _respond

notifications_bp = Blueprint('data_notifications',__name__)


@notifications_bp.route('/api/studio/notifications',methods=['GET','POST'])
def notifications():
    try:
        if not alerts.enabled() or not request.cookies.get('core_session','').startswith('pg.'):
            return _respond(dict(success=False,code='AUTH_REQUIRED'),401)
        session = current_session()
        if not session or not session.get('user_id'):
            return _respond(dict(success=False,code='AUTH_REQUIRED'),401)
        actor = session['user_id']
        write = request.method=='POST'
        if write:
            if not valid_csrf():
                return _respond(dict(success=False,code='FORBIDDEN'),403)
            request.max_content_length=65536
            body=request.get_json(silent=True)
            if not isinstance(body,dict):
                return _respond(dict(success=False,code='INVALID'),400)
        with alerts.connect() as db:
            if write:
                db.execute('SET TRANSACTION READ WRITE')
                error=alerts.change(db,actor,body)
                if error:
                    return _respond(dict(success=False,code=error),403 if error=='FORBIDDEN' else 400)
            data=alerts.inbox(db,actor)
        return _respond(dict(success=True,data=data))
    except Exception:
        return _respond(dict(success=False,code='ALERTS_UNAVAILABLE'),503)
