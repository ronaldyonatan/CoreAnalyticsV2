"""Native admin console for the local SaaS control plane."""
import secrets
from uuid import UUID

from flask import Blueprint, jsonify, request

from app.services.identity_pg_connection import identity_connect
from app.services.session_security import current_session, valid_csrf
from app.services.password_service import hash_password

admin_bp = Blueprint('local_saas_admin', __name__)
PLANS = {'Trial': {'seats': 5, 'gib': 10}, 'Team': {'seats': 25, 'gib': 100},
         'Enterprise': {'seats': 100, 'gib': 1000}}


def allowed(db, actor):
    return db.execute("""
        SELECT count(DISTINCT m.menu_code)=2
        FROM ca_identity.user_group_member ug
        JOIN ca_identity.user_account u ON u.user_id=ug.user_id AND u.is_active AND NOT u.is_locked
        JOIN ca_identity.user_group g ON g.group_id=ug.group_id AND g.is_active AND g.group_code='ADMIN'
        JOIN ca_identity.group_menu_access gm ON gm.group_id=g.group_id AND gm.can_view
        JOIN ca_identity.menu m ON m.menu_id=gm.menu_id AND m.is_active
        WHERE ug.user_id=%s AND (m.menu_code='USER_MANAGEMENT'
            OR (m.menu_code='GROUP_MANAGEMENT' AND gm.can_edit))
    """, (actor,)).fetchone()[0]


def overview(db):
    orgs = db.execute("""
        SELECT coalesce(jsonb_agg(to_jsonb(o) || jsonb_build_object('history', (
            SELECT jsonb_agg(h ORDER BY h.revision DESC) FROM (
              SELECT revision,plan,seats,gib,changed_at FROM ca_saas.plan_history
              WHERE org_id=o.id ORDER BY revision DESC LIMIT 5
            ) h
        )) ORDER BY o.created_at DESC,o.id),'[]') FROM ca_saas.platform_overview o
    """).fetchone()[0]
    for org in orgs:
        if not org['revision']:
            org.update(plan='Trial', **PLANS['Trial'])
    sample = db.execute('SELECT to_jsonb(r) FROM ca_saas.platform_resources r').fetchone()
    return dict(organizations=orgs, sample=sample[0] if sample else None, plans=PLANS)


def change_plan(db, actor, body):
    if not isinstance(body, dict) or set(body) != {'id','revision','plan','seats','gib'}:
        return 'INVALID', 400
    try:
        org_id = UUID(str(body['id']))
    except ValueError:
        return 'INVALID', 400
    if (not isinstance(body['plan'], str) or body['plan'] not in PLANS
            or type(body['revision']) is not int or not 0 <= body['revision'] < 2147483647
            or any(type(body[k]) is not int or not 1 <= body[k] <= 1000000 for k in ('seats','gib'))):
        return 'INVALID', 400
    # Only append at the current revision. Concurrent writers race on the same unique key.
    result = db.execute("""
        INSERT INTO ca_saas.plan_history (org_id,revision,plan,seats,gib,changed_by)
        SELECT id,revision+1,%s,%s,%s,%s FROM ca_saas.platform_overview
        WHERE id=%s AND revision=%s ON CONFLICT DO NOTHING RETURNING revision
    """, (body['plan'], body['seats'], body['gib'], actor, org_id, body['revision'])).fetchone()
    return (None, 200) if result else ('STALE', 409)


def reviewers(db, session, write):
    from app.routes.local_organizations import Problem, field, email_of
    actor, sid = session['user_id'], session.get('session_id')
    if not sid:
        return jsonify(code='AUTH_REQUIRED'), 401
    result = {}
    if write:
        body = request.get_json(silent=True)
        if not isinstance(body, dict) or body.get('confirmed') is not True:
            return jsonify(code='INVALID'), 400
        action = body.get('action')
        person = company = revision = name = address = credential = None
        try:
            reason = field(body, 'reason', 250)
            if len(reason)<3:
                raise ValueError()
            if action=='create' and set(body)=={'action','name','email','reason','confirmed'}:
                name, address = field(body,'name'), email_of(body)
                password = 'Ca!7'+secrets.token_urlsafe(16)
                credential = hash_password(password)
                result['temporaryPassword'] = password
            elif action in ('grant','revoke') and set(body)=={'action','person','company','revision','reason','confirmed'}:
                person, company = UUID(str(body['person'])), UUID(str(body['company']))
                revision = body['revision']
                if type(revision) is not int or not 0<=revision<2**63:
                    raise ValueError()
            else:
                raise ValueError()
        except (ValueError, Problem):
            return jsonify(code='INVALID'), 400
        try:
            with db.transaction():
                result['selected'] = str(db.execute("""SELECT ca_saas.manage_reviewer(
                    %s,%s,%s,%s,%s,%s,%s,%s,%s,%s)""",
                    (actor,sid,action,person,company,revision,reason,name,address,credential)).fetchone()[0])
        except Exception as exc:
            errors = {'P5401':('SEAT_QUOTA',409),'P5410':('FORBIDDEN',403),'P5411':('INVALID',400),
                      'P5412':('EMAIL_TAKEN',409),'P5413':('STALE',409),
                      '40001':('STALE',409),'40P01':('STALE',409)}
            if getattr(exc,'sqlstate',None) not in errors:
                raise
            code,status = errors[exc.sqlstate]
            return jsonify(code=code),status
    result['people'] = db.execute("""
        WITH history AS (SELECT * FROM ca_saas.reviewer_history(%s,%s))
        SELECT coalesce(jsonb_agg(jsonb_build_object(
            'id',a.id,'name',a.full_name,'email',a.email,'temporary',a.temporary_until IS NOT NULL,
            'expired',a.temporary_until<=now(),
            'companies',coalesce((SELECT jsonb_agg(org_id) FROM ca_saas.membership
                WHERE account_id=a.id AND internal_access AND enabled),'[]'),
            'revision',coalesce((SELECT max(revision) FROM history WHERE person=a.id),0),
            'history',coalesce((SELECT jsonb_agg(to_jsonb(h) ORDER BY h.changed_at DESC)
                FROM history h WHERE person=a.id),'[]')
        ) ORDER BY lower(a.full_name),a.id),'[]')
        FROM ca_saas.account a WHERE a.internal_admin
    """,(actor,sid)).fetchone()[0]
    return jsonify(result)


@admin_bp.after_request
def no_cache(response):
    response.headers['Cache-Control'] = 'private, no-store'
    return response


@admin_bp.route('/api/studio/saas-admin', methods=['GET','POST'])
def console():
    if request.host not in ('localhost:8080','127.0.0.1:8080'):
        return jsonify(code='FORBIDDEN'), 403
    if not request.cookies.get('core_session','').startswith('pg.'):
        return jsonify(code='AUTH_REQUIRED'), 401
    session = current_session()
    if not session or not session.get('user_id'):
        return jsonify(code='AUTH_REQUIRED'), 401
    actor = session['user_id']
    write = request.method == 'POST'
    if write:
        request.max_content_length = 4096
        if request.headers.get('Origin') != 'http://' + request.host or not valid_csrf():
            return jsonify(code='FORBIDDEN'), 403
    with identity_connect(application_name='local_saas_admin') as db:
        if write:
            db.execute('SET TRANSACTION READ WRITE')
        can_manage = allowed(db, actor)
        if not write and request.args.get('access') == '1':
            return jsonify(allowed=can_manage)
        if not can_manage:
            return jsonify(code='FORBIDDEN'), 403
        if request.args.get('reviewers')=='1':
            return reviewers(db,session,write)
        if write:
            error, status = change_plan(db, actor, request.get_json(silent=True))
            if error:
                return jsonify(code=error), status
        return jsonify(overview(db))
