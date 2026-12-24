"""Read-only production onboarding for individually assigned native admins."""
from flask import Blueprint, jsonify, request
from app.services.identity_pg_connection import identity_connect
from app.services.session_security import current_session

registry_bp = Blueprint('organization_registry', __name__)


@registry_bp.after_request
def no_cache(response):
    response.headers['Cache-Control'] = 'private, no-store'
    return response


@registry_bp.get('/api/studio/saas-admin')
def registry():
    if not request.cookies.get('core_session','').startswith('pg.'):
        return jsonify(code='AUTH_REQUIRED'),401
    session = current_session()
    if not session or not session.get('user_id'):
        return jsonify(code='AUTH_REQUIRED'),401
    if set(request.args) - {'access'}:
        return jsonify(code='INVALID'),400
    try:
        with identity_connect(application_name='production_organization_registry') as db:
            rows = db.execute('SELECT ca_saas.native_admin_organizations(%s::uuid)',
                              (session['user_id'],)).fetchone()[0]
    except Exception:
        return jsonify(code='REGISTRY_UNAVAILABLE'),503
    if request.args.get('access')=='1':
        return jsonify(allowed=bool(rows))
    if not rows:
        return jsonify(code='FORBIDDEN'),403
    return jsonify(organizations=rows)
