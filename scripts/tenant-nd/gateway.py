"""Tenant boundary. Only this WSGI app is served, never studio or the bridge."""
from contextvars import ContextVar
from psycopg.types.json import Jsonb
from app.services.ea_invitation_queue import new_meetings
from app.services import presentation_designer as decks
import hashlib
import http.client
import json
import os
import re
import secrets
import threading
import time
from uuid import UUID, uuid5

import psycopg
from psycopg.rows import dict_row
from argon2 import PasswordHasher
from argon2.exceptions import VerifyMismatchError
from flask import Flask, jsonify, request, Response
from werkzeug.exceptions import HTTPException
import tenant_service as engine
from app.routes import enterprise_architecture_api as ea

app = Flask(__name__)
app.config["MAX_CONTENT_LENGTH"] = 18 * 1024 * 1024
SLUG = "nitrasanata-dharma"
NAME = "PT Nitrasanata Dharma Tbk"
DOMAIN = "jec.co.id"
ROOT = "/voice-api/api/nd"
TENANT = UUID(os.environ["ND_TENANT"])
ADMIN = UUID(os.environ["ND_ADMIN"])
ACTOR = str(uuid5(TENANT, "internal/" + str(ADMIN)))
COOKIE = "nd_session"
PASSWORD = PasswordHasher()
DUMMY = PASSWORD.hash(secrets.token_urlsafe(32))
ROLES = {"Member", "Analyst", "Executive", "Guest"}
USERS = "Users"
GROUPS = "Groups & Access"
MANAGEMENT = (USERS, GROUPS)
EA = "Enterprise Architecture"
USAGE = "Usage Dashboard"
STUDIO_ROUTES = tuple(engine.routes)
WORK, DESIGN, MEETING = "Workspace", "Presentation Designer", "Meeting Presentation"
MAIL, GUEST = "Email Invitations", "External Guests"
BUSINESS = set(STUDIO_ROUTES).union((EA, USAGE, WORK, DESIGN, MEETING, MAIL, GUEST))
ALL_ROUTES = BUSINESS.union(MANAGEMENT)
# This process only serves the pinned PT. Project the document grant into
# its own database so the stock EA handlers also enforce their membership check.
engine.routes[EA] = "ea_project_management"
# Only the private WSGI process loads these adapters. The browser cannot choose
# the user or permissions passed to a nested Studio request.
context = ContextVar("nd_permissions")
native_links = decks.valid_links


def can(user, *keys):
    uid, grants = context.get()
    return uid == str(user) and grants.issuperset(keys)


def meeting_reader(cur, user, *, project=False):
    return can(user, EA, MEETING) and ea._membership(cur, user, project=True)


def valid_links(cur, user, state, old, membership):
    try:
        # Adding, substituting or unlinking a revision requires full author
        # rights. Editing an unrelated task does not require deck ownership.
        def refs(doc):
            return {(project, key): value for project, key, value in decks.links(doc)}
        if refs(state) != refs(old) and not can(user, EA, MEETING, WORK, DESIGN):
            return False
        return native_links(cur, user, state, old, meeting_reader)
    except (AttributeError, TypeError):
        return False


def enqueue(cur, old, state):
    sender, grants = context.get()
    for n, (project, record, name, address) in enumerate(new_meetings(old, state)):
        if (n >= 100 or not {EA, MAIL} <= grants or len(address) > 254
                or not re.fullmatch(r"[a-z0-9_+.'%-]{1,64}@[a-z0-9-]+(?:[.][a-z0-9-]+)+", address)
                or (address.split("@")[1] != DOMAIN and GUEST not in grants)):
            raise ValueError("Invitation outside access policy")
        meeting = {k:record[k] for k in ("id","title","date","startTime","endTime","room","meetingUrl","owner")
                   if k in record}
        if any(not isinstance(v,str) or len(v)>2048 or not v.isprintable()
               for v in [*meeting.values(),project,name]):
            raise ValueError("Invalid meeting details")
        cur.execute("""INSERT INTO ca_ea.meeting_invitation
            (meeting_id,project_id,recipient,payload,sender,internal_sender)
            VALUES (%s,%s,%s,%s,%s,%s) ON CONFLICT DO NOTHING""",
            (meeting["id"],project,address,Jsonb(dict(meeting=meeting,project=name)),sender,sender==ACTOR))


if ea.PRESENTATIONS:
    raise RuntimeError("Unexpected shared presentation configuration")
# Enable the existing Studio write gate for the PT's local Parquet backend.
# Set this process flag after importing EA to use the scoped registration below.
if os.environ.get("STUDIO_PARQUET_STORAGE") != "local":
    raise RuntimeError("Unexpected PT storage")
os.environ["STUDIO_PRESENTATION_DESIGNER"] = "YES_LOCAL_ONLY"
decks.designer = lambda cur,user: can(user, WORK, DESIGN)
decks.valid_links = valid_links
decks.register(ea.enterprise_architecture_bp, ea._session_user, meeting_reader, ea._reply)
ea.PRESENTATIONS = True
ea.presentation_designer = decks
ea.enqueue = enqueue
engine.studio.register_blueprint(ea.enterprise_architecture_bp)
MANAGE_ACTIONS = {"create-user": USERS, "member": USERS, "save-group": GROUPS, "delete-group": GROUPS}


class Refused(Exception):
    def __init__(self, code="FORBIDDEN", status=403):
        self.code, self.status = code, status


@app.errorhandler(Refused)
def refused(exc):
    return jsonify(code=exc.code), exc.status


@app.errorhandler(Exception)
def unavailable(exc):
    if isinstance(exc, HTTPException):
        return jsonify(code="INVALID"), exc.code
    app.logger.error("Tenant request failed: %s %s", type(exc).__name__, getattr(exc, "sqlstate", ""))
    return jsonify(code="UNAVAILABLE"), 503


@app.after_request
def private(response):
    response.headers["Cache-Control"] = "private, no-store"
    response.headers["X-Content-Type-Options"] = "nosniff"
    return response


@app.before_request
def boundary():
    if request.headers.get("X-Core-Organization") != SLUG:
        raise Refused()
    origin = request.headers.get("Origin", "")
    if request.headers.get("Sec-Fetch-Site", "same-origin") != "same-origin":
        raise Refused()
    expected = "https://coreanalytics.jec.co.id"
    if request.host == "127.0.0.1:18094" and os.environ.get("ND_TRIAL") == "1":
        expected = "http://" + request.host
    if (origin or request.method != "GET") and origin != expected:
        raise Refused()


def directory():
    return psycopg.connect(host="postgres-db", dbname="coreanalytics", user="studio_directory",
        password=os.environ["DIRECTORY_PASSWORD"], sslmode="verify-full",
        sslrootcert=os.environ["CORE_IDENTITY_PG_SSLROOTCERT"], connect_timeout=4,
        row_factory=dict_row, options="-c statement_timeout=5000")


def binding(db):
    row = db.execute("""SELECT created_at FROM nd.installation i JOIN public.studio_binding b USING(tenant)
        WHERE i.tenant=%s AND i.slot=%s AND i.source_admin=%s AND i.active""",
        (TENANT, engine.slot, ADMIN)).fetchone()
    if not row:
        raise Refused()
    return row["created_at"].isoformat()


def internal_admin():
    cookie = request.cookies.get("core_session", "")
    if not re.fullmatch(r"pg\.[\w-]{64}", cookie, re.ASCII):
        raise Refused("AUTH_REQUIRED", 401)
    # A fixed, private endpoint. Never forward the browser's host, other cookies or request path.
    conn = http.client.HTTPConnection("native-web", 80, timeout=5)
    try:
        conn.request("GET", "/voice-api/api/auth/session", headers={"Cookie": "core_session=" + cookie})
        response = conn.getresponse()
        if response.status != 200:
            raise Refused("AUTH_REQUIRED", 401 if response.status == 401 else 503)
        session = json.loads(response.read(1024 * 1024))
    finally:
        conn.close()
    user = session.get("user") or {}
    access = session.get("access") or {}
    if (session.get("success") is not True or session.get("code") != "SESSION_VALID"
            or user.get("user_id") != str(ADMIN) or str(user.get("username")).lower() != "ronald"
            or "ADMIN" not in {g.get("group_code") for g in access.get("groups", [])}
            or not {"USER_MANAGEMENT", "GROUP_MANAGEMENT"} <= {m.get("menu_code") for m in access.get("menus", [])}):
        raise Refused()
    return ACTOR


def digest(token):
    return hashlib.sha256(token.encode()).digest()


def actor(db):
    if request.headers.get("X-Core-Scope") == "internal":
        return internal_admin()
    if request.cookies.get("core_session") or request.headers.get("X-Core-Scope") != "member":
        raise Refused()
    user = db.execute("""SELECT p.id FROM nd.ticket t JOIN nd.person p ON p.id=t.person
        WHERE t.digest=%s AND t.expires>now() AND p.enabled
          AND (p.initial_until IS NULL OR p.initial_until>now())""",
        (digest(request.cookies.get(COOKIE, "")),)).fetchone()
    if not user:
        raise Refused("AUTH_REQUIRED", 401)
    return str(user["id"])


def policy(db):
    row = db.execute("SELECT revision,disabled FROM nd.feature_policy WHERE tenant=%s", (TENANT,)).fetchone()
    if not row:
        raise Refused()
    return dict(revision=row["revision"], available=sorted(BUSINESS), enabled=sorted(BUSINESS.difference(row["disabled"])))


def profile(db, uid):
    admin = uid == ACTOR
    people = db.execute("""SELECT id::text,email,name,role,enabled,initial_until IS NOT NULL AS temporary
        FROM nd.person ORDER BY id""").fetchall()
    groups = db.execute("""SELECT t.id::text,t.name,t.revision,t.routes,
        ARRAY(SELECT person::text FROM nd.assignment WHERE team=t.id ORDER BY person) AS members
        FROM nd.team t ORDER BY t.id""").fetchall()
    principal = dict(id=ACTOR, name="Ronald Yonatan", email="ronald", role="Internal Admin",
                     internal=True, enabled=True)
    active = [principal] + [p for p in people if p["enabled"]]
    user = next((p for p in active if p["id"] == uid), None)
    if not user:
        raise Refused()
    if user.get("temporary"):
        return dict(user=user, passwordChange=True, active=None, organizations=[], issued=[], pending=[]), None
    grants = ALL_ROUTES if admin else {r for g in groups if uid in g["members"] for r in g["routes"]}
    enabled = set(policy(db)["enabled"])
    grants = grants.intersection(enabled.union(MANAGEMENT))
    menu = {}
    for route in STUDIO_ROUTES:
        if route in grants:
            module = "Dashboards" if route == "Dashboard Library" else "Data Studio"
            menu.setdefault(module, []).append(route)
    for module, routes in ((EA, (EA, MEETING, MAIL, GUEST)), (WORK, (WORK, DESIGN))):
        if grants.intersection(routes):
            menu[module] = [r for r in routes if r in grants]
    if USAGE in grants:
        menu.setdefault("Dashboards", []).append(USAGE)
    if grants.intersection(MANAGEMENT):
        menu["Management"] = [route for route in MANAGEMENT if route in grants]
    org = dict(slug=SLUG, name=NAME, role=user["role"])
    current = dict(**org, nativeStudio=True, studioState="ready", settings=dict(zone="Asia/Jakarta", currency="IDR"),
                   modules=list(menu), menu=menu, count=len(active)-1, invitations=[], requests=[])
    if "Management" in menu:
        # A delegated administrator can manage ordinary accounts and groups within
        # their own grants. Only the native administrator can appoint other admins.
        assignable = grants.intersection(BUSINESS)
        protected = {p for g in groups if not set(g["routes"]) <= assignable for p in g["members"]}
        editable = {p["id"] for p in people if admin or (p["id"] != uid and p["id"] not in protected)}
        current.update(
            members=[dict(p, readOnly=p["id"] not in editable) for p in people],
            groups=[dict(g, readOnly=not set(g["routes"]) <= enabled.union(MANAGEMENT) or not admin and (GROUPS not in grants
                         or not set(g["routes"]) <= assignable or not set(g["members"]) <= editable))
                    for g in groups],
            domains=[dict(name=DOMAIN, primary=True, verified=False)])
    # The synthetic manager group created by the engine has all routes.
    # Project explicit PT routes instead, even for internal administrators.
    groups = [dict(g, routes=sorted(enabled.intersection(g["routes"]))) for g in groups]
    groups.append(dict(id=str(uuid5(TENANT, "enabled-internal")), name="PT operator",
                       members=[ACTOR], routes=sorted(enabled)))
    scope = dict(slot=str(engine.slot), tenant=str(TENANT), actor=uid, groups=groups,
                 members=[dict(id=p["id"], name=p["name"], manager=False) for p in active],
                 modules=["Data Studio", "Dashboards"])
    return dict(user=user, active=current, organizations=[org], internalAdmin=admin, pending=[], issued=[]), scope


def issue(db, uid):
    token = secrets.token_urlsafe(48)
    db.execute("DELETE FROM nd.ticket WHERE expires<=now() OR person=%s", (uid,))
    db.execute("INSERT INTO nd.ticket VALUES (%s,%s,now()+interval '8 hours')", (digest(token), uid))
    result = jsonify(profile(db, uid)[0])
    result.set_cookie(COOKIE, token, path=ROOT+"/", httponly=True, samesite="Strict", secure=os.environ.get("ND_TRIAL") != "1")
    return result


def end_session(db, uid):
    db.execute("DELETE FROM nd.ticket WHERE person=%s", (uid,))
    result = jsonify(success=True)
    result.delete_cookie(COOKIE, path=ROOT+"/")
    return result


def failed_password(db, uid):
    return db.execute("""UPDATE nd.person SET failures=(failures+1)%%5,
        locked_until=CASE WHEN failures>=4 THEN now()+interval '15 minutes' END WHERE id=%s
        RETURNING locked_until IS NOT NULL AS locked""", (uid,)).fetchone()["locked"]


def login(db, data):
    email = str(data.get("email", "")).strip().lower()
    password = data.get("password")
    if request.cookies.get("core_session"):
        raise Refused("SESSION_CONFLICT", 409)
    if request.headers.get("X-Core-Scope") != "member" or not isinstance(password, str) or not 1 <= len(password) <= 256:
        raise Refused()
    account = db.execute("""SELECT id,credential FROM nd.person WHERE email=%s AND enabled
        AND (initial_until IS NULL OR initial_until>now()) AND (locked_until IS NULL OR locked_until<=now())
        FOR UPDATE""", (email,)).fetchone()
    try:
        verified = PASSWORD.verify(account["credential"] if account else DUMMY, password)
    except VerifyMismatchError:
        verified = False
    if not account or not verified:
        if account:
            failed_password(db, account["id"])
        return jsonify(code="LOGIN_FAILED"), 401
    db.execute("UPDATE nd.person SET failures=0,locked_until=NULL WHERE id=%s", (account["id"],))
    return issue(db, str(account["id"]))


def change_password(db, uid, data):
    if uid == ACTOR:
        raise Refused("ACCESS_DENIED")
    current, new = data.get("current"), data.get("password")
    check(isinstance(current, str) and 1 <= len(current) <= 256 and isinstance(new, str) and 12 <= len(new) <= 128)
    row = db.execute("""SELECT credential FROM nd.person
        WHERE id=%s AND enabled AND initial_until IS NULL AND (locked_until IS NULL OR locked_until<=now())
        FOR UPDATE""", (uid,)).fetchone()
    if not row or actor(db) != uid:
        raise Refused("AUTH_REQUIRED", 401)
    try:
        PASSWORD.verify(row["credential"], current)
    except VerifyMismatchError:
        if failed_password(db, uid):
            db.execute("DELETE FROM nd.ticket WHERE person=%s", (uid,))
            return jsonify(code="AUTH_REQUIRED"), 401
        return jsonify(code="CURRENT_PASSWORD"), 400
    if current == new:
        raise Refused("PASSWORD_REUSE", 400)
    db.execute("UPDATE nd.person SET credential=%s,failures=0,locked_until=NULL WHERE id=%s",
               (PASSWORD.hash(new), uid))
    db.execute("INSERT INTO nd.activity(actor,action,subject) VALUES (%s,'change-password',%s)", (uid, uid))
    return end_session(db, uid)


def check(value):
    if not value:
        raise Refused("INVALID", 400)


def identifier(value):
    try:
        return str(UUID(str(value)))
    except ValueError:
        raise Refused("INVALID", 400)


def authorize_management(db, uid, action, data):
    # Read current permissions under the same transaction lock as the mutation.
    # Never accept an actor, role or list of grants supplied by the client as proof.
    if action not in MANAGE_ACTIONS:
        raise Refused()
    current = profile(db, uid)[0]["active"] if uid != ACTOR else None
    if uid != ACTOR and (not current or MANAGE_ACTIONS[action] not in current["menu"].get("Management", [])):
        raise Refused("ACCESS_DENIED")
    if action == "save-group":
        paths = data.get("routes")
        check(isinstance(paths, list) and all(isinstance(p, str) and p in ALL_ROUTES for p in paths)
              and len(paths) == len(set(paths)) and isinstance(data.get("members"), list))
        if not set(paths) <= set(policy(db)["enabled"]).union(MANAGEMENT):
            raise Refused("ACCESS_DENIED")
    if uid == ACTOR:
        if action=="create-user" and data.get("group"):
            team = db.execute("SELECT routes FROM nd.team WHERE id=%s",(identifier(data["group"]),)).fetchone()
            if not team or not set(team["routes"]) <= set(policy(db)["enabled"]).union(MANAGEMENT):
                raise Refused("ACCESS_DENIED")
        return
    writable_groups = {g["id"] for g in current["groups"] if not g["readOnly"]}
    writable_people = {p["id"] for p in current["members"] if not p["readOnly"]}
    if action == "member" and identifier(data.get("id")) not in writable_people:
        raise Refused("ACCESS_DENIED")
    if action == "create-user" and data.get("group") and identifier(data["group"]) not in writable_groups:
        raise Refused("ACCESS_DENIED")
    if action in ("save-group", "delete-group") and data.get("id") and identifier(data["id"]) not in writable_groups:
        raise Refused("ACCESS_DENIED")
    if action == "save-group":
        allowed = {r for items in current["menu"].values() for r in items if r in BUSINESS}
        if not set(data["routes"]) <= allowed or not {identifier(m) for m in data["members"]} <= writable_people:
            raise Refused("ACCESS_DENIED")


def manage(db, uid, action, data):
    authorize_management(db, uid, action, data)
    name = str(data.get("name", "")).strip()
    role = data.get("role")
    credential = None
    if action in ("create-user", "save-group"):
        check(1 <= len(name) <= 80 and name.isprintable())
    if action in ("create-user", "member"):
        check(role in ROLES)
    if action == "create-user":
        email = str(data.get("email", "")).lower().strip()
        if not re.fullmatch(r"[a-z0-9][a-z0-9._+-]{0,63}@jec\.co\.id", email):
            raise Refused("DOMAIN_MISMATCH", 400)
        password = secrets.token_urlsafe(20) + "aA1!"
        person = db.execute("""INSERT INTO nd.person(email,name,role,credential,initial_until)
            VALUES (%s,%s,%s,%s,now()+interval '24 hours') ON CONFLICT DO NOTHING RETURNING id""",
            (email, name, role, PASSWORD.hash(password))).fetchone()
        if not person:
            raise Refused("ACCOUNT_EXISTS", 409)
        subject = person["id"]
        if data.get("group"):
            team = identifier(data["group"])
            check(db.execute("UPDATE nd.team SET revision=revision+1 WHERE id=%s", (team,)).rowcount)
            db.execute("INSERT INTO nd.assignment VALUES (%s,%s)", (team, subject))
        credential = dict(email=email, password=password)
    elif action == "member":
        subject = identifier(data.get("id"))
        check(isinstance(data.get("enabled"), bool))
        check(db.execute("UPDATE nd.person SET role=%s,enabled=%s WHERE id=%s",
                         (role, data["enabled"], subject)).rowcount)
        db.execute("DELETE FROM nd.ticket WHERE person=%s", (subject,))
    elif action == "delete-group":
        subject = identifier(data.get("id"))
        check(db.execute("DELETE FROM nd.team WHERE id=%s AND revision=%s", (subject, data.get("revision"))).rowcount)
    elif action == "save-group":
        paths = data["routes"]
        members = {identifier(i) for i in data["members"]}
        if data.get("id"):
            subject = identifier(data["id"])
            check(db.execute("""UPDATE nd.team SET name=%s,routes=%s,revision=revision+1
                WHERE id=%s AND revision=%s""", (name, paths, subject, data.get("revision"))).rowcount)
            db.execute("DELETE FROM nd.assignment WHERE team=%s", (subject,))
        else:
            subject = db.execute("INSERT INTO nd.team(name,routes) VALUES (%s,%s) RETURNING id", (name, paths)).fetchone()["id"]
        for member in members:
            check(db.execute("INSERT INTO nd.assignment SELECT %s,id FROM nd.person WHERE id=%s", (subject, member)).rowcount)
    else:
        raise Refused()
    db.execute("INSERT INTO nd.activity(actor,action,subject) VALUES (%s,%s,%s)", (uid, action, subject))
    return credential


@app.get(ROOT + "/registry")
def registry():
    internal_admin()
    with directory() as db:
        created = binding(db)
        features = policy(db)
    return jsonify(allowed=True, organizations=[dict(name=NAME, slug=SLUG, admin="ronald",
                   domain=DOMAIN, created=created, active=True, features=features)])


@app.put(ROOT + "/registry/<slug>/features")
def set_features(slug):
    if slug != SLUG or request.headers.get("X-Core-Scope") != "internal":
        raise Refused()
    uid = internal_admin()
    check(request.content_length and request.content_length <= 8192)
    data = request.get_json()
    check(isinstance(data, dict) and type(data.get("revision")) is int)
    enabled = data.get("enabled")
    check(isinstance(enabled, list) and all(isinstance(v,str) and v in BUSINESS for v in enabled))
    disabled = sorted(BUSINESS.difference(enabled))
    with directory() as db:
        binding(db)
        db.execute("SELECT pg_advisory_xact_lock(hashtext('nd.management'))")
        row = db.execute("""UPDATE nd.feature_policy SET disabled=%s,revision=revision+1
            WHERE tenant=%s AND revision=%s RETURNING revision""",(disabled,TENANT,data["revision"])).fetchone()
        if not row:
            raise Refused("POLICY_CHANGED",409)
        db.execute("INSERT INTO nd.feature_history(tenant,revision,actor,disabled) VALUES (%s,%s,%s,%s)",
                   (TENANT,row["revision"],uid,disabled))
        return jsonify(policy(db))


@app.post(ROOT + "/<action>")
def control(action):
    data = request.get_json()
    check(isinstance(data, dict) and data.get("slug") == SLUG and request.content_length and request.content_length <= 32768)
    with directory() as db:
        binding(db)
        if action == "login":
            return login(db, data)
        if action in MANAGE_ACTIONS:
            db.execute("SELECT pg_advisory_xact_lock(hashtext('nd.management'))")
        uid = actor(db)
        if action != "session" and data.get("actor") != uid:
            raise Refused()
        if action == "logout" and uid != ACTOR:
            return end_session(db, uid)
        if action == "change-password":
            return change_password(db, uid, data)
        if action == "set-password" and uid != ACTOR:
            password = data.get("password")
            check(isinstance(password, str) and 12 <= len(password) <= 128)
            row = db.execute("SELECT credential FROM nd.person WHERE id=%s AND initial_until>now() FOR UPDATE", (uid,)).fetchone()
            check(row)
            try:
                PASSWORD.verify(row["credential"], password)
                raise Refused("PASSWORD_REUSE", 400)
            except VerifyMismatchError:
                pass
            db.execute("UPDATE nd.person SET credential=%s,initial_until=NULL WHERE id=%s", (PASSWORD.hash(password), uid))
            return issue(db, uid)
        credential = None
        if action != "session":
            credential = manage(db, uid, action, data)
        result, _ = profile(db, uid)
        if action == "session" and not data.get("actor"):
            db.execute("INSERT INTO nd.activity(actor,action) VALUES (%s,'open')", (uid,))
        if credential:
            result["temporaryCredential"] = credential
        return jsonify(result)


_size_lock = threading.Lock()
_size_cache = (0, None)


def parquet_bytes():
    # Only this PT's read-only data mount. Never follow links or scan audit/host paths.
    global _size_cache
    with _size_lock:
        now = time.monotonic()
        if now < _size_cache[0]:
            return _size_cache[1]
        todo = ["/var/lib/coreanalytics/parquet"]
        size = 0
        try:
            while todo:
                with os.scandir(todo.pop()) as entries:
                    for item in entries:
                        if time.monotonic() - now > 2:
                            raise TimeoutError()
                        if item.is_dir(follow_symlinks=False):
                            todo.append(item.path)
                        elif item.is_file(follow_symlinks=False):
                            size += item.stat(follow_symlinks=False).st_size
        except OSError:
            size = None  # An incomplete scan is not zero usage.
        _size_cache = (now + 60, size)
        return size


@app.get(ROOT + "/usage/<slug>/<person>")
def usage(slug, person):
    if slug != SLUG:
        raise Refused()
    with directory() as db:
        db.execute("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY")
        binding(db)
        uid = actor(db)
        if uid != person:
            raise Refused()
        info = profile(db, uid)[0]["active"]
        if not info or USAGE not in info["menu"].get("Dashboards", []):
            raise Refused()
        row = db.execute("""SELECT *, now() AS measured,
            (SELECT count(*) FROM nd.person WHERE enabled AND initial_until IS NULL) AS activated,
            (SELECT count(DISTINCT t.person) FROM nd.ticket t JOIN nd.person p ON p.id=t.person
             WHERE p.enabled AND p.initial_until IS NULL AND t.expires>now()) AS sessions
            FROM nd.usage_summary""").fetchone()
        history = db.execute("""SELECT d::date::text AS day, coalesce(opens,0) AS opens,
            coalesce(people,0) AS people FROM generate_series(0,29) n
            CROSS JOIN LATERAL (SELECT (now() AT TIME ZONE 'Asia/Jakarta')::date - n AS d) days
            LEFT JOIN nd.usage_opens ON day=d ORDER BY d""").fetchall()
    return jsonify(members=info["count"], activated=row["activated"], sessions=row["sessions"],
                   objects=row["objects"] or {}, jobs=row["jobs"] or {}, history=history,
                   databaseBytes=row["database_bytes"], parquetBytes=parquet_bytes(),
                   measuredAt=row["measured"].isoformat(),
                   eaUpdated=row["ea_updated"].isoformat() if row["ea_updated"] else None)


EA_PATHS = {
    "enterprise-architecture/meeting-invitations": {"GET"},
    "enterprise-architecture/access": {"GET"},
    "enterprise-architecture/workspace": {"GET", "PUT"},
    "enterprise-architecture/meeting-actions/approve": {"POST"},
    "management/users": {"GET"},
}


@app.route(ROOT + "/native/<slug>/<person>/<path:path>", methods=["GET","POST","PATCH","PUT","DELETE"])
def studio(slug, person, path):
    file_read = request.method == "GET" and re.fullmatch(r"enterprise-architecture/task-files/[a-fA-F0-9-]{36}", path)
    deck = ((path=="enterprise-architecture/presentations" and request.method in ("GET","POST")) or
            (request.method in ("GET","PUT") and re.fullmatch(r"enterprise-architecture/presentations/[a-fA-F0-9-]{36}",path)))
    architecture = deck or file_read or request.method in EA_PATHS.get(path, ())
    if slug != SLUG or ".." in path or (not architecture and not re.fullmatch(
            r"(?:studio/(?:native-|historical-validation)|user-appearance)[a-zA-Z0-9_./-]*", path)):
        raise Refused()
    with directory() as db:
        binding(db)
        uid = actor(db)
        if person != uid:
            raise Refused()
        if path.startswith("user-appearance") and request.method != "GET" and path != "user-appearance/"+uid:
            raise Refused()
        data, scope = profile(db, uid)
        if not scope:
            raise Refused()
        menu = data["active"]["menu"]
        allowed = frozenset(r for items in menu.values() for r in items)
        if deck:
            if not ({WORK, DESIGN} <= allowed or
                    (request.method=="GET" and request.args.get("meeting") and {EA, MEETING} <= allowed)):
                raise Refused()
        elif architecture:
            if EA not in allowed or (path.endswith("/meeting-invitations") and MAIL not in allowed):
                raise Refused()
            if path == "management/users":
                # Pickers only. Do not expose internal identities or directory privileges.
                search = request.args.get("search", "")[:100].casefold()
                people = db.execute("""SELECT id::text AS user_id,name AS display_name,email,
                    email AS username,true AS is_active FROM nd.person
                    WHERE enabled AND initial_until IS NULL ORDER BY name,id""").fetchall()
                return jsonify(success=True, items=[p for p in people
                    if search in (p["display_name"]+" "+p["email"]).casefold()][:100])
        elif not path.startswith("user-appearance") and not (
                menu.get("Data Studio") or "Dashboard Library" in menu.get("Dashboards", [])):
            raise Refused()
    # Resolve grants from this directory only. Native auth cookies never reach Studio.
    marker = context.set((uid,allowed))
    try:
        return forward(path, scope, file_read)
    finally:
        context.reset(marker)


def forward(path, scope, file_read):
    token = engine.session(scope)
    csrf = secrets.token_urlsafe(32)
    with engine.studio.test_client(use_cookies=False) as client:
        res = client.open("/api/"+path, method=request.method, data=request.get_data(),
            query_string=request.query_string.decode("ascii"), content_type=request.content_type,
            base_url="http://localhost:8080", headers={"Cookie":"core_session=pg."+token+"; core_csrf="+csrf,
            "Origin":"http://localhost:8080","X-CSRF-Token":csrf})
        if file_read and res.status_code == 200 and res.mimetype == "application/octet-stream":
            return Response(res.get_data(), mimetype=res.mimetype,
                            headers={"Content-Disposition": res.headers["Content-Disposition"]})
        if not res.is_json:
            raise Refused("STUDIO_UNAVAILABLE", res.status_code if res.status_code >= 400 else 502)
        return Response(res.get_data(), status=res.status_code, mimetype="application/json")


if __name__ == "__main__":
    from waitress import serve
    serve(app, host="0.0.0.0", port=5010, threads=4, max_request_body_size=18*1024*1024)

