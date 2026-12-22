"""Local SaaS onboarding. Separate identity and session domain from native accounts."""
import base64
import hashlib
from html import escape
import os
import re
import secrets
from uuid import UUID

from flask import Blueprint, current_app, jsonify, request
from psycopg.errors import InsufficientPrivilege, UniqueViolation
from psycopg.types.json import Jsonb

from app.services.identity_pg_connection import identity_connect
from app.services.password_service import hash_password, validate_password_policy, verify_password

org_bp = Blueprint('local_org', __name__)
COOKIE = 'ca_local_org'
COOKIE_PATH = '/voice-api/api/local-org'
MENUS = {
    'Dashboards': ['Dashboard Library', 'Executive Briefing'],
    'Data Studio': ['Connections', 'Datasets', 'ETL & Pipelines', 'Data Forensics',
                    'Chart Library', 'Dashboard Designer', 'Scheduler'],
    'Enterprise Architecture': ['Strategic Plan', 'KPI', 'Annual RKAT'],
    'Project Management': ['Projects', 'Meetings'],
    'Workspace': ['Tasks', 'Presentation Designer'],
    'CORA': ['Ask CORA'],
}
MODULES = set(MENUS)
MANAGERS = ('Owner','Admin')
ROLES = {'Member', 'Analyst', 'Executive', 'Admin', 'Guest'}
SETTINGS = ('industry', 'size', 'country', 'currency', 'zone', 'language')


class Problem(Exception):
    def __init__(self, code='INVALID', status=400):
        self.code, self.status = code, status


def field(body, name, limit=80):
    value = body.get(name)
    if not isinstance(value, str) or not 0 < len(value.strip()) <= limit or '\x00' in value:
        raise Problem()
    return value.strip()


def email_of(body):
    email = field(body, 'email', 160).lower()
    # Accept a single mailbox only, without display names or address lists.
    local, _, domain = email.partition('@')
    if (not re.fullmatch(r"[a-z0-9.!#$%&'*+/=?^_`{|}~-]+", local)
            or local.startswith('.') or local.endswith('.') or '..' in local
            or not re.fullmatch(r'[^\s@.]+(?:\.[^\s@.]+)+', domain)):
        raise Problem('EMAIL')
    email_domain(domain)
    return email


def email_domain(value):
    domain = value.strip().lower()
    if len(domain)>253 or not re.fullmatch(
            r'[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+', domain):
        raise Problem('DOMAIN_INVALID')
    return domain


def require_domain(db, org, email):
    domain = email_domain(email.split('@')[-1])
    if not db.execute('SELECT 1 FROM ca_saas.organization_domain WHERE org_id=%s AND domain=%s',
                      (org,domain)).fetchone():
        raise Problem('DOMAIN_MISMATCH',403)


def txt_matches(domain, token):
    # Only send the public DNS record name. Never send the challenge, account or PT.
    import requests
    name = '_coreanalytics.'+domain
    try:
        with requests.Session() as http:
            http.trust_env=False
            response=http.get('https://dns.google/resolve',params={'name':name,'type':'TXT'},
                              timeout=(3,5),allow_redirects=False)
            response.raise_for_status()
            data=response.json()
        if data.get('Status') not in (0,3):
            raise Problem('DNS_UNAVAILABLE',503)
        return data['Status']==0 and any(
            r.get('type')==16 and r.get('name','').lower().rstrip('.')==name
            and r.get('data') in (token,'"'+token+'"') for r in data.get('Answer',[]))
    except (requests.RequestException,ValueError,TypeError,AttributeError):
        raise Problem('DNS_UNAVAILABLE',503)


def verify_domain(db,actor,org,email,body,action):
    domain=email_domain(field(body,'domain',240))
    if org:
        if not db.execute("""SELECT 1 FROM ca_saas.membership m JOIN ca_saas.organization o ON o.id=m.org_id
            WHERE m.account_id=%s AND m.org_id=%s AND m.enabled AND m.role='Owner' AND o.slug=%s""",
            (actor,org,field(body,'slug',40))).fetchone():
            raise Problem('FORBIDDEN',403)
    else:
        require_unbound(db,actor)
        if domain!=email.split('@')[-1] or body.get('slug'):
            raise Problem('DOMAIN_MISMATCH',403)
    if db.execute("""SELECT 1 FROM ca_saas.organization_domain WHERE domain=%s
                     AND org_id IS DISTINCT FROM %s""",(domain,org)).fetchone():
        raise Problem('DOMAIN_TAKEN',409)
    if action=='domain-start':
        db.execute("""INSERT INTO ca_saas.domain_proof AS p(account_id,org_id,domain,token,expires_at)
            VALUES(%s,%s,%s,%s,now()+interval '24 hours') ON CONFLICT (account_id) DO UPDATE SET
            org_id=excluded.org_id,domain=excluded.domain,token=excluded.token,expires_at=excluded.expires_at,
            verified_at=NULL WHERE p.domain<>excluded.domain OR p.org_id IS DISTINCT FROM excluded.org_id
            OR p.expires_at<=now()""",(actor,org,domain,'coreanalytics-verify='+secrets.token_urlsafe(32)))
        return
    row=db.execute("""SELECT token FROM ca_saas.domain_proof WHERE account_id=%s AND domain=%s
        AND org_id IS NOT DISTINCT FROM %s AND expires_at>now() FOR UPDATE""",(actor,domain,org)).fetchone()
    if not row:
        raise Problem('DOMAIN_REQUIRED',409)
    if not txt_matches(domain,row[0]):
        raise Problem('DNS_PENDING',409)
    db.execute('UPDATE ca_saas.domain_proof SET verified_at=now() WHERE account_id=%s',(actor,))
    if org:
        db.execute('SELECT ca_saas.claim_domain(%s,%s,false)',(actor,org))


def digest(value):
    return hashlib.sha256(value.encode()).digest()


def authenticate(db, action, body):
    email = email_of(body)
    password = body.get('password')
    if not isinstance(password, str) or not 1 <= len(password) <= 128:
        raise Problem('PASSWORD')
    if action == 'register':
        if not validate_password_policy(password)[0]:
            raise Problem('PASSWORD')
        row = db.execute("""INSERT INTO ca_saas.account(full_name,email,password_hash)
            VALUES (%s,%s,%s) ON CONFLICT(email) DO NOTHING RETURNING id""",
            (field(body, 'name'), email, hash_password(password))).fetchone()
        if not row:
            raise Problem('EMAIL_TAKEN', 409)
        return row[0]
    row = db.execute("""SELECT id,password_hash,locked_until>now() FROM ca_saas.account
                        WHERE email=%s FOR UPDATE""", (email,)).fetchone()
    if not row or row[2]:
        return None
    if not verify_password(password, row[1]):
        db.execute("""UPDATE ca_saas.account SET failures=(failures+1) %% 5,
                   locked_until=CASE WHEN failures>=4 THEN now()+interval '5 minutes' END
                   WHERE id=%s""", (row[0],))
        return None
    db.execute('UPDATE ca_saas.account SET failures=0,locked_until=NULL WHERE id=%s', (row[0],))
    return row[0]


def require_unbound(db, actor):
    # Serialize admissions for this identity. Disabled memberships are still binding.
    row = db.execute("""SELECT internal_admin FROM ca_saas.account WHERE id=%s FOR UPDATE""",(actor,)).fetchone()
    if not row or row[0] or db.execute("SELECT 1 FROM ca_saas.membership WHERE account_id=%s",(actor,)).fetchone():
        raise Problem('PT_BOUND',403)


def initial_group(db, key, slug, body):
    group = body.get('group')
    if group is None:
        return None
    groups = db.execute('SELECT ca_saas.local_group_access(%s,%s)',(key,slug)).fetchone()[0]['groups']
    if body.get('role')=='Admin' or not any(g['id']==group for g in groups):
        raise Problem('GROUP_INVALID',409)
    return group


def direct_user(db, org, body, group):
    role = field(body,'role')
    if role not in ROLES:
        raise Problem()
    email = email_of(body)
    require_domain(db,org,email)
    temporary = 'Ca!7'+secrets.token_urlsafe(16)
    row = db.execute("""INSERT INTO ca_saas.account(full_name,email,password_hash,temporary_until)
        VALUES (%s,%s,%s,now()+interval '24 hours') ON CONFLICT(email) DO NOTHING RETURNING id""",
        (field(body,'name'),email,hash_password(temporary))).fetchone()
    if not row:
        raise Problem('ACCOUNT_EXISTS',409)
    admit(db,org,row[0],email,role,group)
    return dict(email=email,password=temporary)


def invite(db, org, item, group=None):
    if not isinstance(item, dict):
        raise Problem()
    email, role = email_of(item), field(item, 'role')
    if role not in ROLES:
        raise Problem()
    require_domain(db,org,email)
    if db.execute("""SELECT 1 FROM ca_saas.membership m JOIN ca_saas.account a ON a.id=m.account_id
                     WHERE org_id=%s AND a.email=%s""", (org, email)).fetchone():
        raise Problem('ALREADY_MEMBER', 409)
    if db.execute("""SELECT 1 FROM ca_saas.account a WHERE email=%s AND (internal_admin OR
            EXISTS (SELECT FROM ca_saas.membership WHERE account_id=a.id))""",(email,)).fetchone():
        raise Problem('RECIPIENT',409)
    code = secrets.token_urlsafe(24)
    db.execute("""INSERT INTO ca_saas.invitation(org_id,email,role,digest,expires_at,group_id)
                  VALUES (%s,%s,%s,%s,now()+interval '7 days',%s)
                  ON CONFLICT(org_id,email) DO UPDATE SET role=excluded.role,digest=excluded.digest,
                  expires_at=excluded.expires_at, group_id=excluded.group_id""", (org, email, role, digest(code),group))
    return dict(email=email, code=code)


def email_invite(db, org, item, group=None):
    from app.services import local_quota_delivery as delivery
    invitation = invite(db,org,item,group)
    name = db.execute("SELECT name FROM ca_saas.organization WHERE id=%s",(org,)).fetchone()[0]
    link = 'http://'+request.host+'/?core_view=organization#invite='+invitation['code']
    message = f"Anda diundang ke {name} sebagai {item['role']}. Tautan aktivasi berlaku sekali selama 7 hari di Docker lokal. Abaikan jika tidak mengenal organisasi ini."
    html = f'<h2>CoreAnalytics</h2><p>{escape(message)}</p><p><a href="{escape(link)}">Aktifkan akun</a></p>'
    if delivery.send_email(invitation['email'],'CoreAnalytics · Undangan organisasi',message+'\n'+link,html):
        raise Problem('MAIL_FAILED',503)


def activate(db, body):
    row = db.execute("""SELECT org_id,email,role,group_id FROM ca_saas.invitation
        WHERE digest=%s AND expires_at>now() FOR UPDATE""",(digest(field(body,'code')),)).fetchone()
    if not row or row[1]!=email_of(body):
        raise Problem('INVITE',403)
    org,email,role,group = row
    require_domain(db,org,email)
    exists = db.execute('SELECT id FROM ca_saas.account WHERE email=%s',(email,)).fetchone()
    if exists:
        require_unbound(db,exists[0])
    actor = authenticate(db,'login' if exists else 'register',body)
    if actor:
        admit(db,org,actor,email,role,group)
    return actor


def create_org(db, actor, body, issued):
    require_unbound(db,actor)
    slug = field(body, 'slug', 40)
    if not re.fullmatch('[a-z0-9]+(-[a-z0-9]+)*', slug):
        raise Problem('SLUG')
    settings = {k: field(body, k) for k in SETTINGS}
    modules = body.get('modules')
    if not isinstance(modules, list) or not 1 <= len(modules) <= len(MODULES) or not all(
            isinstance(m, str) and m in MODULES for m in modules) or len(set(modules)) != len(modules):
        raise Problem()
    logo = body.get('logo')
    if logo is not None:
        if not isinstance(logo, str) or len(logo)>400000 or not re.fullmatch('data:image/png;base64,[a-zA-Z0-9+/]+=*', logo):
            raise Problem('LOGO')
        try:
            data = base64.b64decode(logo.split(',')[1], validate=True)
        except ValueError:
            raise Problem('LOGO')
        if not data.startswith(b'\x89PNG\r\n\x1a\n') or any(
                not 0 < int.from_bytes(data[i:i+4], 'big') <= 256 for i in (16, 20)):
            raise Problem('LOGO')
    row = db.execute("""INSERT INTO ca_saas.organization(slug,name,settings,modules,logo)
                 VALUES (%s,%s,%s,%s,%s) ON CONFLICT(slug) DO NOTHING RETURNING id""",
                 (slug, field(body, 'name', 64), Jsonb(settings), modules, logo)).fetchone()
    if not row:
        raise Problem('SLUG_TAKEN', 409)
    org = row[0]
    db.execute('SELECT ca_saas.claim_domain(%s,%s,true)',(actor,org))
    db.execute("INSERT INTO ca_saas.membership(account_id,org_id,role) VALUES (%s,%s,'Owner')", (actor, org))
    team = body.get('team', [])
    if not isinstance(team, list) or len(team) > 30:
        raise Problem('TEAM')
    for person in team:
        issued.append(invite(db, org, person))
    if len({i['email'] for i in issued}) != len(issued):
        raise Problem('TEAM')
    return org


def admit(db, org, user, email, role, group=None):
    require_unbound(db,user)
    require_domain(db,org,email)
    if not db.execute("""INSERT INTO ca_saas.membership(account_id,org_id,role,initial_group)
                  VALUES (%s,%s,%s,%s) ON CONFLICT DO NOTHING RETURNING role""", (user, org, role,group)).fetchone():
        raise Problem('ALREADY_MEMBER', 409)
    db.execute('DELETE FROM ca_saas.access_request WHERE account_id=%s', (user,))
    db.execute('DELETE FROM ca_saas.invitation WHERE email=%s AND org_id=%s', (email, org))


def change_group(db, key, slug, body, modules, delete):
    try:
        group = UUID(field(body,'id')) if delete or 'id' in body else None
        members = body.get('members', [])
        if not isinstance(members,list) or not all(isinstance(x,str) for x in members):
            raise Problem()
        members = [UUID(x) for x in members]
    except ValueError:
        raise Problem()
    revision = body.get('revision')
    if group and (type(revision) is not int or not 1 <= revision < 2147483647):
        raise Problem()
    allowed = {route for module in modules for route in MENUS[module]}
    routes = body.get('routes', [])
    if (not isinstance(routes,list) or not all(isinstance(x,str) and x in allowed for x in routes)
            or len(set(routes))!=len(routes) or len(set(members))!=len(members)):
        raise Problem()
    try:
        result = db.execute("""SELECT ca_saas.local_group_access(%s,%s,%s,%s,%s::integer,%s,%s::text[],%s::uuid[])""",
            (key,slug,'delete' if delete else 'save',group,revision,
             None if delete else field(body,'name'),routes,members)).fetchone()[0]
    except UniqueViolation:
        raise Problem('GROUP_TAKEN',409)
    except InsufficientPrivilege:
        raise Problem('FORBIDDEN',403)
    if not result['updated']:
        raise Problem('CHANGED',409)


def studio_status(db, session_key, slug, actor):
    if os.getenv('CORE_LOCAL_STUDIO_BRIDGE') != 'YES_LOCAL_ONLY':
        return None
    return db.execute('SELECT ca_saas.local_studio_context(%s,%s,%s,false)',
                      (session_key, slug, actor)).fetchone()[0]


def quota(db, org):
    from app.routes.local_saas_admin import PLANS
    row = db.execute("""SELECT plan,seats,gib,members,usage,
        (SELECT sampled_at FROM ca_saas.platform_resources)
        FROM ca_saas.platform_overview WHERE id=%s""", (org,)).fetchone()
    if not row:
        raise Problem('FORBIDDEN',403)
    plan,seats,gib,members,usage,sampled = row
    usage = usage or {}
    keys = ('database','parquet','audit')
    used = sum(usage[k] for k in keys) if all(k in usage for k in keys) else None
    return dict(plan=plan or 'Trial',seats=seats or PLANS['Trial']['seats'],
                gib=gib or PLANS['Trial']['gib'],members=members,bytes=used,
                blockedJobs=usage.get('quotaBlocked',0),
                measuredAt=sampled.isoformat() if sampled else None)


def snapshot(db, actor, org, issued, session_key):
    name, email, internal, bound = db.execute("""SELECT full_name,email,internal_admin,
        EXISTS(SELECT FROM ca_saas.membership WHERE account_id=a.id) FROM ca_saas.account a WHERE id=%s""", (actor,)).fetchone()
    memberships = db.execute("""SELECT o.slug,o.name,m.role FROM ca_saas.membership m
        JOIN ca_saas.organization o ON o.id=m.org_id WHERE account_id=%s AND m.enabled ORDER BY m.joined_at""", (actor,))
    result = dict(user=dict(id=str(actor), name=name, email=email), active=None, issued=issued,
                  internalAdmin=internal, bound=bound or internal,
                  organizations=[dict(slug=s, name=n, role=r) for s,n,r in memberships])
    proof=db.execute("""SELECT domain,token,verified_at IS NOT NULL FROM ca_saas.domain_proof
        WHERE account_id=%s AND org_id IS NOT DISTINCT FROM %s AND expires_at>now()""",(actor,org)).fetchone()
    if proof:
        result['domainProof']=dict(domain=proof[0],token=proof[1],verified=proof[2])
    result['pending'] = [r[0] for r in db.execute("""SELECT o.slug FROM ca_saas.access_request a
        JOIN ca_saas.organization o ON o.id=a.org_id WHERE account_id=%s""", (actor,))]
    if org:
        row = db.execute("""SELECT o.slug,o.name,m.role,o.settings,o.modules,o.logo
            FROM ca_saas.membership m JOIN ca_saas.organization o ON o.id=m.org_id
            WHERE m.account_id=%s AND m.org_id=%s AND m.enabled""", (actor, org)).fetchone()
        if not row:
            raise Problem('FORBIDDEN', 403)
        access = db.execute('SELECT ca_saas.local_group_access(%s,%s)', (session_key,row[0])).fetchone()[0]
        manage = row[2] in MANAGERS
        menu = {name:[r for r in MENUS[name] if manage or r in access['grants']] for name in row[4]}
        menu = {name:routes for name,routes in menu.items() if routes}
        active = dict(slug=row[0], name=row[1], role=row[2], settings=row[3], modules=list(menu), menu=menu, logo=row[5],
                      requests=[], invitations=[])
        status = studio_status(db, session_key, row[0], actor)
        if status:
            active['nativeStudio'] = status['enabled']
            active['studioState'] = status['state']
        active['count'] = db.execute('SELECT count(*) FROM ca_saas.membership WHERE org_id=%s AND enabled', (org,)).fetchone()[0]
        if row[2] == 'Owner':
            active['storage'] = db.execute('SELECT ca_saas.owner_storage(%s)', (session_key,)).fetchone()[0]
        if manage:
            if os.getenv('CORE_LOCAL_STUDIO_BRIDGE')=='YES_LOCAL_ONLY':
                active['quota']=quota(db,org)
            active['domains']=[dict(name=d,primary=p,verified=v) for d,p,v in db.execute(
                'SELECT domain,is_primary,verified_at IS NOT NULL FROM ca_saas.organization_domain WHERE org_id=%s ORDER BY is_primary DESC,domain',
                (org,))]
            active['groups'] = access['groups']
            active['members'] = [dict(id=str(u),name=n,email=e,role=r,enabled=b,internal=i,temporary=temp) for u,n,e,r,b,i,temp in db.execute("""
                SELECT a.id,a.full_name,a.email,m.role,m.enabled,m.internal_access,a.temporary_until IS NOT NULL FROM ca_saas.membership m
                JOIN ca_saas.account a ON m.account_id=a.id WHERE m.org_id=%s
                ORDER BY (m.role='Owner') DESC,lower(a.full_name),a.id""", (org,))]
            active['requests'] = [dict(id=str(u),name=n,email=e) for u,n,e in db.execute("""
                SELECT a.id,a.full_name,a.email FROM ca_saas.access_request r
                JOIN ca_saas.account a ON a.id=r.account_id WHERE org_id=%s ORDER BY requested_at""", (org,))]
            active['invitations'] = [dict(email=e,role=r,group=g) for e,r,g in db.execute("""
                SELECT email,role,group_id FROM ca_saas.invitation WHERE org_id=%s AND expires_at>now() ORDER BY email""", (org,))]
        result['active'] = active
    return result


def execute(db, action, body):
    key = digest(request.cookies.get(COOKIE, ''))
    issued = []
    credential = None
    if action=='invitation-info':
        row=db.execute("""SELECT o.name,i.role,i.email,a.id IS NOT NULL FROM ca_saas.invitation i
            JOIN ca_saas.organization o ON o.id=i.org_id LEFT JOIN ca_saas.account a ON a.email=i.email
            WHERE i.digest=%s AND i.expires_at>now()""",(digest(field(body,'code')),)).fetchone()
        if not row:
            raise Problem('INVITE',403)
        return jsonify(organization=row[0],role=row[1],email=row[2],registered=row[3])
    if action in ('recovery-request','recovery-verify','recovery-reset'):
        from app.services.local_org_recovery import recover
        return recover(db,action,body)
    if action == 'logout':
        db.execute('DELETE FROM ca_saas.login_session WHERE digest=%s', (key,))
        response = jsonify(user=None)
        response.delete_cookie(COOKIE, path=COOKIE_PATH)
        return response
    new_session = action in ('register','login','activate')
    if new_session:
        actor = activate(db,body) if action=='activate' else authenticate(db, action, body)
        if not actor:
            # Commit the failed attempt, unlike errors that roll back a business operation.
            return jsonify(code='CREDENTIALS'), 401
    else:
        session = db.execute("""SELECT account_id FROM ca_saas.login_session
            WHERE digest=%s AND expires_at>now() FOR UPDATE""",(key,)).fetchone()
        if not session:
            if action=='session':
                return jsonify(user=None)
            raise Problem('SESSION',401)
        actor=session[0]
        if action!='session' and body.get('actor')!=str(actor):
            raise Problem('SESSION',401)
    email, temporary, expired, internal = db.execute("""SELECT email,temporary_until IS NOT NULL,
        temporary_until<=now(),internal_admin FROM ca_saas.account WHERE id=%s FOR UPDATE""",(actor,)).fetchone()
    if expired:
        raise Problem('TEMP_EXPIRED',403)
    if action=='set-password':
        password=body.get('password')
        if not temporary:
            raise Problem('FORBIDDEN',403)
        if not isinstance(password,str) or not validate_password_policy(password)[0]:
            raise Problem('PASSWORD')
        previous=db.execute("SELECT password_hash FROM ca_saas.account WHERE id=%s",(actor,)).fetchone()[0]
        if verify_password(password,previous):
            raise Problem('PASSWORD_REUSE')
        db.execute("UPDATE ca_saas.account SET temporary_until=NULL,password_hash=%s WHERE id=%s",
                   (hash_password(password),actor))
        db.execute('DELETE FROM ca_saas.account_recovery WHERE account_id=%s',(actor,))
        db.execute('DELETE FROM ca_saas.login_session WHERE account_id=%s',(actor,))
        temporary=False
        new_session=True
    if new_session:
        db.execute('DELETE FROM ca_saas.login_session WHERE digest=%s OR expires_at<=now()', (key,))
        token = secrets.token_urlsafe(40)
        key = digest(token)
        # No tenant is bound to a temporary session, including for native Studio.
        db.execute("""INSERT INTO ca_saas.login_session(digest,account_id,org_id,expires_at)
            SELECT %s,%s,CASE WHEN count(*)=1 AND NOT %s THEN (array_agg(org_id))[1] END,
                now()+CASE WHEN %s THEN interval '10 minutes' ELSE interval '8 hours' END
            FROM ca_saas.membership WHERE account_id=%s AND enabled""",(key,actor,temporary,temporary,actor))
    if temporary:
        if action not in ('login','session'):
            raise Problem('FORBIDDEN',403)
        response=jsonify(user=dict(id=str(actor),email=email,name=''),passwordChange=True,
                         organizations=[],issued=[],pending=[],active=None)
        if new_session:
            response.set_cookie(COOKIE, token, httponly=True, samesite='Strict', path=COOKIE_PATH, max_age=600)
        return response
    org = db.execute('SELECT org_id FROM ca_saas.login_session WHERE digest=%s',(key,)).fetchone()[0]
    if action in ('request','join'):
        require_unbound(db,actor)
    if org and not db.execute("""SELECT 1 FROM ca_saas.membership
            WHERE account_id=%s AND org_id=%s AND enabled FOR SHARE""",(actor,org)).fetchone():
        db.execute('UPDATE ca_saas.login_session SET org_id=NULL WHERE digest=%s',(key,))
        org = None
    if action=='quota-channels':
        from app.services import local_quota_delivery as delivery
        if (not org or not delivery.enabled() or os.getenv('CORE_LOCAL_STUDIO_BRIDGE')!='YES_LOCAL_ONLY'
                or not db.execute("""SELECT 1 FROM ca_saas.membership m JOIN ca_saas.organization o ON o.id=m.org_id
                    WHERE o.id=%s AND o.slug=%s AND m.account_id=%s AND m.enabled AND m.role='Owner'""",
                    (org,body.get('slug'),actor)).fetchone()):
            raise Problem('FORBIDDEN',403)
        error=delivery.change(db,org,actor,email,body)
        # Commit unsuccessful guesses and rate limits too.
        return jsonify(code=error,channels=delivery.settings(db,org,actor,email)),400 if error else 200
    if action=='quota':
        if (os.getenv('CORE_LOCAL_STUDIO_BRIDGE')!='YES_LOCAL_ONLY' or not org
                or db.execute("""SELECT 1 FROM ca_saas.organization o JOIN ca_saas.membership m ON o.id=m.org_id
                       WHERE o.id=%s AND o.slug=%s AND m.account_id=%s AND m.enabled
                         AND m.role IN ('Owner','Admin')""",(org,body.get('slug'),actor)).fetchone() is None):
            raise Problem('FORBIDDEN',403)
        return jsonify(quota=quota(db,org))
    if org and action in ('studio','dashboard') and os.getenv('CORE_LOCAL_STUDIO_BRIDGE') == 'YES_LOCAL_ONLY':
        # Block the old schema-based editor during provisioning and after cutover.
        slug = db.execute('SELECT slug FROM ca_saas.organization WHERE id=%s', (org,)).fetchone()[0]
        if studio_status(db, key, slug, actor):
            raise Problem('NATIVE_STUDIO_REQUIRED', 409)
    if action == 'dashboard':
        from app.routes.local_organization_dashboards import dashboard
        return jsonify(dashboard(db, key, org, body))
    if action == 'studio':
        from app.routes.local_organization_studio import studio
        return jsonify(studio(db, key, org, body))
    if action in ('domain-start','domain-verify'):
        verify_domain(db,actor,org,email,body,action)
    elif action == 'create':
        org = create_org(db, actor, body, issued)
    elif action == 'switch':
        if not internal:
            raise Problem('FORBIDDEN',403)
        row = db.execute("""SELECT m.org_id FROM ca_saas.membership m JOIN ca_saas.organization o ON o.id=m.org_id
                           WHERE m.account_id=%s AND o.slug=%s AND m.enabled AND m.internal_access FOR SHARE OF m""", (actor, field(body,'slug',40))).fetchone()
        if not row:
            raise Problem('FORBIDDEN', 403)
        org = row[0]
    elif action == 'request':
        row = db.execute("""SELECT id FROM ca_saas.organization WHERE slug=%s""", (field(body,'slug',40),)).fetchone()
        if not row:
            raise Problem('NOT_FOUND', 404)
        require_domain(db,row[0],email)
        if db.execute('SELECT 1 FROM ca_saas.membership WHERE account_id=%s AND org_id=%s', (actor,row[0])).fetchone():
            raise Problem('ALREADY_MEMBER', 409)
        db.execute("""INSERT INTO ca_saas.access_request(org_id,account_id) VALUES (%s,%s)
                      ON CONFLICT DO NOTHING""", (row[0],actor))
    elif action == 'join':
        row = db.execute("""SELECT org_id,role,group_id FROM ca_saas.invitation
            WHERE digest=%s AND email=%s AND expires_at>now() FOR UPDATE""", (digest(field(body,'code')),email)).fetchone()
        if not row:
            raise Problem('INVITE', 403)
        org = row[0]
        admit(db, org, actor, email, row[1],row[2])
    elif action in ('approve','reject','create-user','invite','revoke','member','save-group','delete-group'):
        slug = field(body,'slug',40)
        manager = db.execute("""SELECT m.role,o.modules FROM ca_saas.membership m JOIN ca_saas.organization o ON o.id=m.org_id
            WHERE m.account_id=%s AND m.org_id=%s AND o.slug=%s AND m.enabled
              AND m.role IN ('Owner','Admin') FOR UPDATE OF o""", (actor, org, slug)).fetchone()
        if not manager:
            raise Problem('FORBIDDEN', 403)
        owner = manager[0]=='Owner'
        if action in ('save-group','delete-group'):
            change_group(db,key,slug,body,manager[1],action=='delete-group')
        elif action in ('create-user','invite','revoke'):
            recipient = email_of(body)
            if not owner and ((action!='revoke' and field(body,'role')=='Admin') or db.execute("""
                SELECT 1 FROM ca_saas.invitation WHERE org_id=%s AND email=%s AND role='Admin'
                """,(org,recipient)).fetchone()):
                raise Problem('FORBIDDEN',403)
            if action=='create-user':
                credential=direct_user(db,org,body,initial_group(db,key,slug,body))
            elif action=='invite':
                email_invite(db,org,body,initial_group(db,key,slug,body))
            else:
                db.execute('DELETE FROM ca_saas.invitation WHERE org_id=%s AND email=%s',(org,recipient))
        else:
            try:
                user = UUID(field(body,'id'))
            except ValueError:
                raise Problem()
            if action=='member':
                role = field(body,'role')
                enabled = body.get('enabled')
                if role not in ROLES or type(enabled) is not bool:
                    raise Problem()
                if user==actor or (not owner and role=='Admin'):
                    raise Problem('FORBIDDEN',403)
                if not db.execute("""UPDATE ca_saas.membership SET role=%s,enabled=%s
                    WHERE org_id=%s AND account_id=%s AND NOT internal_access AND role<>'Owner' AND (%s OR role<>'Admin')
                    RETURNING role""",(role,enabled,org,user,owner)).fetchone():
                    raise Problem('FORBIDDEN',403)
                if not enabled:
                    db.execute('DELETE FROM ca_saas.login_session WHERE account_id=%s',(user,))
            else:
                row = db.execute("""DELETE FROM ca_saas.access_request r USING ca_saas.account a
                    WHERE r.account_id=a.id AND r.org_id=%s AND r.account_id=%s RETURNING a.email""", (org,user)).fetchone()
                if not row:
                    raise Problem('NOT_FOUND',404)
                if action == 'approve':
                    email_invite(db,org,dict(email=row[0],role='Member'))
    elif action!='session' and not new_session:
        raise Problem('INVALID',404)
    if action in ('create','join','switch'):
        db.execute('UPDATE ca_saas.login_session SET org_id=%s WHERE digest=%s', (org,key))
        db.execute('UPDATE ca_saas.account SET last_org_id=%s WHERE id=%s', (org,actor))
    profile = snapshot(db, actor, org, issued, key)
    if action == 'create' and not (profile['active'].get('storage') or {}).get('ready'):
        raise Problem('STORAGE', 503)
    if credential:
        profile['temporaryCredential']=credential
    response = jsonify(profile)
    if new_session:
        response.set_cookie(COOKIE, token, httponly=True, samesite='Strict', path=COOKIE_PATH, max_age=28800)
    return response


@org_bp.after_request
def no_cache(response):
    response.headers['Cache-Control'] = 'no-store'
    return response


@org_bp.post('/api/local-org/<action>')
def dispatch(action):
    if (os.getenv('CORE_LOCAL_ORGANIZATIONS') != 'YES_LOCAL_ONLY'
            or os.getenv('CORE_IDENTITY_PG_HOST') != 'postgres-db'
            or request.host not in ('localhost:8080','127.0.0.1:8080')
            or request.headers.get('Origin') != 'http://' + request.host
            or request.headers.get('X-Core-Organization') != 'local'
            or not request.is_json):
        return jsonify(code='FORBIDDEN'),403
    request.max_content_length = 10*1024*1024 if action in ('studio','dashboard') else 500000 if action == 'create' else 131072 if action=='save-group' else 4096
    body = request.get_json(silent=True)
    if not isinstance(body,dict):
        return jsonify(code='INVALID'),400
    try:
        with identity_connect(application_name='local_org') as db:
            db.execute('SET TRANSACTION READ WRITE')
            return execute(db,action,body)
    except Problem as problem:
        return jsonify(code=problem.code),problem.status
    except Exception as error:
        domain_errors={'P5403':('DOMAIN_MISMATCH',403),'P5404':('DOMAIN_REQUIRED',409),'P5405':('DOMAIN_TAKEN',409)}
        if getattr(error,'sqlstate',None) in domain_errors:
            code,status=domain_errors[error.sqlstate]
            return jsonify(code=code),status
        if getattr(error,'sqlstate',None)=='P5402':
            return jsonify(code='GROUP_INVALID'),409
        if getattr(error,'sqlstate',None)=='P5401':
            return jsonify(code='SEAT_QUOTA'),409
        current_app.logger.error('Local onboarding failed (%s)', type(error).__name__)
        return jsonify(code='UNAVAILABLE'),503
