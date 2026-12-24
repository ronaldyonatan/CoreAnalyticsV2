"""Local Connections trial. Metadata and encrypted writes use PostgreSQL."""
import hashlib
import hmac
import json
import os
import stat
import time
import uuid
from contextlib import closing, contextmanager, ExitStack

from cryptography.exceptions import InvalidTag
from cryptography.hazmat.primitives.ciphers.aead import AESGCM
from psycopg.errors import CheckViolation
from flask import Blueprint, request

from app.connectors.registry import capabilities, resolve
from app.connectors.sqlserver import trial_sql_private_ips
from app.routes.c1_studio_native_preview_api import _key, _respond
from app.routes.studio_connections_api import _body, _mutating, _target
from app.services.auth_service import get_user_access_profile
from app.services.identity_pg_connection import identity_connect
from app.services.identity_pg_repository import identity_pg
from app.services.session_security import current_session
from app.services import studio_native_stored
from app.services.studio_native_query_policy import approved_connections, production_queries
from app.services.studio_row_access_policy import (
    RowRestriction, parse_resolved_policy, text_column_predicate, validate_policy_spec,
)

native_connections_bp = Blueprint("c1_studio_native_connections", __name__, url_prefix="/api/studio/native-connections")

_SOURCE_TEST_ERRORS = {
    "sqlserver": {
        "SQL_OPENSSL_UNAVAILABLE", "SQL_TLS_CERTIFICATE_UNTRUSTED", "SQL_TLS_NEGOTIATION_FAILED",
        "SQL_LOGIN_FAILED", "SQL_DATABASE_UNAVAILABLE", "SQL_CONNECTION_TIMEOUT", "SQL_HOST_UNREACHABLE",
    },
    "azure_sql": {"SQL_OPENSSL_UNAVAILABLE", "SQL_TLS_CERTIFICATE_UNTRUSTED", "SQL_TLS_NEGOTIATION_FAILED", "SQL_LOGIN_FAILED", "SQL_DATABASE_UNAVAILABLE", "SQL_CONNECTION_TIMEOUT", "SQL_HOST_UNREACHABLE"},
    "redshift": {"REDSHIFT_CONNECTION_FAILED", "REDSHIFT_SERVER_UNVERIFIED"},
    "mysql": {"RELATIONAL_CONNECTION_FAILED"},
    "mariadb": {"RELATIONAL_CONNECTION_FAILED"},
    "bigquery": {"BIGQUERY_PERMISSION_DENIED", "BIGQUERY_DATASET_NOT_FOUND",
                 "BIGQUERY_UNAVAILABLE", "BIGQUERY_CONNECTION_FAILED"},
    "postgresql": {
        "POSTGRESQL_CLIENT_NOT_ALLOWED", "POSTGRESQL_DATABASE_UNAVAILABLE", "POSTGRESQL_LOGIN_REJECTED",
        "POSTGRESQL_TLS_FAILED", "POSTGRESQL_CONNECT_TIMEOUT", "POSTGRESQL_HOST_UNREACHABLE",
    },
}


@native_connections_bp.before_request
def guard():
    if os.getenv("C1_STUDIO_NATIVE_CONNECTIONS_ENABLED") != "YES_LOCAL_ONLY":
        return _respond({"success": False, "code": "NATIVE_CONNECTION_TRIAL_DISABLED"}, 503)


@native_connections_bp.errorhandler(PermissionError)
def denied(exc):
    code = str(exc)
    if code not in ("AUTH_REQUIRED", "DATA_STUDIO_FORBIDDEN", "CSRF_ORIGIN_REJECTED"):
        code = "NATIVE_CONNECTION_ACCESS_DENIED"
    return _respond({"success": False, "code": code}, 401 if code == "AUTH_REQUIRED" else 403)


@native_connections_bp.errorhandler(ValueError)
def invalid(exc):
    code = str(exc)
    if not code.isascii() or not code.replace("_", "").isalnum() or code != code.upper():
        code = "NATIVE_CONNECTION_INVALID"
    return _respond({"success": False, "code": code}, getattr(exc, "http_status", 400))


@native_connections_bp.errorhandler(Exception)
def unavailable(exc):
    if isinstance(exc, CheckViolation):
        code = {
            "dataset_used_by_chart": "NATIVE_DATASET_USED_BY_CHART",
            "dataset_archive_active_run": "NATIVE_DATASET_ARCHIVE_ACTIVE_RUN",
            "dataset_connection_archived": "NATIVE_DATASET_CONNECTION_ARCHIVED",
            "native_dataset_archived": "NATIVE_DATASET_ARCHIVED",
            "native_connection_archived": "NATIVE_CONNECTION_ARCHIVED",
        }.get(exc.diag.constraint_name)
        if code:
            return _respond({"success": False, "code": code}, 409)
    return _respond({"success": False, "code": "NATIVE_CONNECTION_UNAVAILABLE"}, 503)


def _principal():
    if not request.cookies.get("core_session", "").startswith("pg."):
        raise PermissionError("AUTH_REQUIRED")
    session = current_session()
    if not session or not session.get("user_id"):
        raise PermissionError("AUTH_REQUIRED")
    actor = str(uuid.UUID(str(session["user_id"])))
    profile = get_user_access_profile(actor, backend=identity_pg)
    from app.services.studio_menu_access import studio_request_allowed
    if not studio_request_allowed(profile["menus"]):
        raise PermissionError("DATA_STUDIO_FORBIDDEN")
    return actor


def call(actor, action, connection_id=None, *, fields=None):
    payload = json.dumps({"action": action, **(fields or {})}, separators=(",", ":"), allow_nan=False)
    epoch = int(time.time())
    nonce = uuid.uuid4()
    message = f"studio-connections-v1|{uuid.UUID(actor)}|CONNECTION|{connection_id or '*'}|{epoch}|{nonce}|{payload}"
    signature = hmac.new(_key(), message.encode(), hashlib.sha256).hexdigest()
    with identity_connect(application_name="c1_native_connections") as conn:
        if action in ("CREATE", "EDIT"):
            conn.execute("SET TRANSACTION READ WRITE")
        result = conn.execute(
            "SELECT ca_studio.c1_native_connections(%s::uuid,%s::uuid,%s::bigint,%s::uuid,%s,%s)",
            (actor, connection_id, epoch, nonce, payload, signature),
        ).fetchone()[0]
    if not isinstance(result, dict):
        raise RuntimeError("NATIVE_CONNECTION_INVALID_RESPONSE")
    return result


def runtime_call(actor, operation, connection_id, version=None):
    epoch, nonce = int(time.time()), uuid.uuid4()
    version_text = version if version is not None else "*"
    message = (f"studio-runtime-v1|{uuid.UUID(actor)}|CONNECTION|{connection_id}|{epoch}|"
               f"{nonce}|{operation}|{version_text}")
    signature = hmac.new(_key(), message.encode(), hashlib.sha256).hexdigest()
    with identity_connect(application_name="c1_native_connection_runtime") as conn:
        if operation in ("ACTIVATE", "DEACTIVATE"):
            conn.execute("SET TRANSACTION READ WRITE")
        result = conn.execute(
            "SELECT ca_studio.c1_native_connection_runtime(%s::uuid,%s::uuid,%s::bigint,"
            "%s::uuid,%s,%s::integer,%s)",
            (actor, connection_id, epoch, nonce, operation, version, signature),
        ).fetchone()[0]
    if not isinstance(result, dict):
        raise RuntimeError("NATIVE_CONNECTION_INVALID_RESPONSE")
    return result


def dataset_call(actor, action, connection_id, dataset_id=None, *, fields=None):
    payload = json.dumps({"action": action, **(fields or {})}, separators=(",", ":"), allow_nan=False)
    epoch, nonce = int(time.time()), uuid.uuid4()
    message = (f"studio-direct-dataset-v1|{uuid.UUID(actor)}|{connection_id}|{dataset_id or '*'}|"
               f"{epoch}|{nonce}|{payload}")
    signature = hmac.new(_key(), message.encode(), hashlib.sha256).hexdigest()
    with identity_connect(application_name="c1_native_direct_dataset") as conn:
        if action == "SAVE":
            conn.execute("SET TRANSACTION READ WRITE")
        result = conn.execute(
            "SELECT ca_studio.c1_native_direct_dataset(%s::uuid,%s::uuid,%s::uuid,%s::bigint,%s::uuid,%s,%s)",
            (actor, connection_id, dataset_id, epoch, nonce, payload, signature),
        ).fetchone()[0]
    if not isinstance(result, dict):
        raise RuntimeError("NATIVE_DATASET_INVALID_RESPONSE")
    return result


def _credential_context(connection_id):
    return f"coreanalytics-studio-native-connections-v2:{connection_id}".encode()


def _runtime_body(record, connection_id):
    try:
        password = AESGCM(_vault_key()).decrypt(
            bytes.fromhex(record["nonce_hex"]), bytes.fromhex(record["ciphertext_hex"]),
            _credential_context(connection_id),
        ).decode()
    except (InvalidTag, ValueError, KeyError, TypeError):
        raise RuntimeError("NATIVE_CONNECTION_INVALID_CREDENTIAL") from None
    return {**record["target"], "password": password}


def _vault_key():
    path = os.environ["C1_STUDIO_CONNECTION_VAULT_KEY_FILE"]
    with os.fdopen(os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK), "rb") as stream:
        info = os.fstat(stream.fileno())
        if not stat.S_ISREG(info.st_mode) or info.st_uid != os.getuid() or info.st_mode & 0o077:
            raise RuntimeError("NATIVE_CONNECTION_VAULT_KEY_PERMISSIONS")
        material = stream.read(66).strip()
    if len(material) != 64:
        raise RuntimeError("NATIVE_CONNECTION_VAULT_KEY_INVALID")
    try:
        return bytes.fromhex(material.decode("ascii"))
    except ValueError:
        raise RuntimeError("NATIVE_CONNECTION_VAULT_KEY_INVALID") from None


@contextmanager
def _source_policy():
    from app.connectors.postgresql_adapter import trial_postgresql_tls
    from app.connectors.typesense_adapter import trial_typesense_endpoints
    postgres_tls = tuple(os.getenv(f"C1_STUDIO_NATIVE_POSTGRES_TLS_{key}") for key in ("ENDPOINT", "NAME", "CA"))
    with ExitStack() as stack:
        stack.enter_context(trial_postgresql_tls(postgres_tls if all(postgres_tls) else None))
        stack.enter_context(trial_sql_private_ips(
            os.getenv("C1_STUDIO_NATIVE_SQL_PRIVATE_IPS", "").split(","),
            trust_certificate_ips=os.getenv("C1_STUDIO_NATIVE_SQL_TRUST_CERT_IPS", "").split(",")))
        stack.enter_context(trial_typesense_endpoints(
            filter(None, os.getenv("C1_STUDIO_NATIVE_TYPESENSE_ENDPOINTS", "").split(",")),
            http_endpoints=filter(None, os.getenv("C1_STUDIO_NATIVE_TYPESENSE_HTTP_ENDPOINTS", "").split(","))))
        yield


def _test(body):
    connector = resolve(body["connector_type"])
    target = _target(body)
    connector.validate_target(target)
    try:
        result = connector.test_connection(target)
    except Exception:
        return False
    if not isinstance(result, dict):
        return False
    if result.get("success") is False:
        code = result.get("code")
        if isinstance(code, str) and code in _SOURCE_TEST_ERRORS.get(body["connector_type"], ()):
            raise ValueError(code)
    return result.get("success") is True


def _result(result, status=200):
    if result.get("success") is True:
        return _respond(result, status)
    if result.get("code") in ("NATIVE_CONNECTION_ACCESS_DENIED", "NATIVE_DATASET_ACCESS_DENIED"):
        return _respond(result, 403)
    return _respond(result, 409)


def _query_enabled(feature):
    if os.getenv('CORE_PG_POOL_PROFILE') == 'production' or os.getenv('CORE_SQL_QUERY_PRODUCTION') == 'YES':
        return production_queries()
    return os.getenv('C1_STUDIO_NATIVE_SQL_QUERY_' + feature) == 'YES_LOCAL_ONLY'


@native_connections_bp.get("")
def index():
    actor = _principal()
    visibility = request.args.get("visibility", "active")
    if visibility not in ("active", "archived"):
        raise ValueError("NATIVE_CONNECTION_INVALID")
    if visibility == "archived":
        return _result(call(actor, "LIST", fields={"visibility": visibility}))
    result = call(actor, "LIST")
    # Send only a capability on visible connections, never the execution login.
    if result.get('success') is True:
        allowed = approved_connections()
        for row in result['data']:
            key = str(row['connection_id']).lower()
            row['sql_query_enabled'] = bool(
                (key in allowed or production_queries())
                and row.get('is_active', True)
                and (row.get('connector_type') or row.get('connection_type') or '').lower() == 'sqlserver'
                and (not allowed.get(key) or row.get('login_username') == allowed[key])
                and _query_enabled('PREVIEW')
                and _query_enabled('SAVE'))
    return _result(result)


@native_connections_bp.post("/<uuid:connection_id>/archive")
def change_connection_archive(connection_id):
    actor = _principal()
    _mutating()
    body = request.get_json(silent=True)
    if not isinstance(body, dict) or set(body) != {"archived", "expected_version"} or (
        type(body["archived"]) is not bool or type(body["expected_version"]) is not int
        or not 1 <= body["expected_version"] <= 2147483647
    ):
        raise ValueError("NATIVE_CONNECTION_INVALID")
    payload = json.dumps({
        "action": "ARCHIVE" if body["archived"] else "RESTORE",
        "expected_version": body["expected_version"],
    }, separators=(",", ":"))
    epoch, nonce = int(time.time()), uuid.uuid4()
    message = f"studio-connection-archive-v1|{actor}|CONNECTION|{connection_id}|{epoch}|{nonce}|{payload}"
    signature = hmac.new(_key(), message.encode(), hashlib.sha256).hexdigest()
    with identity_connect(application_name="c1_native_connection_archive") as conn:
        conn.execute("SET TRANSACTION READ WRITE")
        result = conn.execute(
            "SELECT ca_studio.c1_native_connection_archive(%s::uuid,%s::uuid,%s::bigint,%s::uuid,%s,%s)",
            (actor, connection_id, epoch, nonce, payload, signature),
        ).fetchone()[0]
    return _result(result)


@native_connections_bp.get("/dataset-catalog")
def direct_catalog():
    selection = request.args.get("visibility", "active")
    operation = {"active": "LIST", "archived": "ARCHIVED", "all": "ALL"}.get(selection)
    if operation is None or set(request.args) - {"visibility"} or len(request.args.getlist("visibility")) > 1:
        raise ValueError("NATIVE_DATASET_INPUT_INVALID")
    return _result(dataset_management(_principal(), operation))


def dataset_management(actor, operation, dataset_id=None, **fields):
    epoch, nonce = int(time.time()), uuid.uuid4()
    payload = json.dumps({"action": operation, **fields}, separators=(",", ":"), ensure_ascii=False)
    message = f"studio-dataset-management-v1|{actor}|DATASET|{dataset_id or '*'}|{epoch}|{nonce}|{payload}"
    signature = hmac.new(_key(), message.encode(), hashlib.sha256).hexdigest()
    with identity_connect(application_name="c1_native_dataset_management") as conn:
        if operation in ("UPDATE", "ARCHIVE", "RESTORE"):
            conn.execute("SET TRANSACTION READ WRITE")
        result = conn.execute(
            "SELECT ca_studio.c1_native_dataset_management(%s::uuid,%s::uuid,%s::bigint,%s::uuid,%s,%s)",
            (actor, dataset_id, epoch, nonce, payload, signature),
        ).fetchone()[0]
    return result


@native_connections_bp.get("/datasets/<uuid:dataset_id>/settings")
def dataset_settings(dataset_id):
    return _result(dataset_management(_principal(), "GET", dataset_id))


@native_connections_bp.get("/dataset-snapshots")
def dataset_snapshots():
    actor = _principal()
    if request.args:
        raise ValueError("NATIVE_DATASET_INPUT_INVALID")
    epoch, nonce = int(time.time()), uuid.uuid4()
    signature = hmac.new(_key(), f"{actor}|DATASET|*|{epoch}|{nonce}".encode(), hashlib.sha256).hexdigest()
    with identity_connect(application_name="c1_native_dataset_snapshot") as conn:
        result = conn.execute(
            "SELECT ca_studio.c1_native_dataset_snapshot_read(%s::uuid,%s::bigint,%s::uuid,%s)",
            (actor, epoch, nonce, signature),
        ).fetchone()[0]
    return _result(result)


@native_connections_bp.patch("/datasets/<uuid:dataset_id>/settings")
def update_dataset_settings(dataset_id):
    actor = _principal()
    _mutating()
    request.max_content_length = 16_000
    body = request.get_json(silent=True)
    operation = body.get("action") if isinstance(body, dict) else None
    keys = {"action", "expected_version"}
    if operation == "UPDATE":
        keys |= {"dataset_name", "description"}
    if operation not in ("UPDATE", "ARCHIVE", "RESTORE") or set(body) != keys:
        raise ValueError("NATIVE_DATASET_INPUT_INVALID")
    version = body["expected_version"]
    if type(version) is not int or not 1 <= version < 2147483647:
        raise ValueError("NATIVE_DATASET_INPUT_INVALID")
    fields = {"expected_version": version}
    if operation == "UPDATE":
        name, description = body["dataset_name"], body["description"]
        if (not isinstance(name, str) or not 1 <= len(name.strip()) <= 150
                or not isinstance(description, str) or len(description) > 1000):
            raise ValueError("NATIVE_DATASET_INPUT_INVALID")
        fields.update(dataset_name=name.strip(), description=description)
    return _result(dataset_management(actor, operation, dataset_id, **fields))


def dataset_pdp(actor, dataset_id, operation, **fields):
    epoch, nonce = int(time.time()), uuid.uuid4()
    payload = json.dumps({"action": operation, **fields}, separators=(",", ":"), ensure_ascii=False)
    message = f"studio-dataset-pdp-v1|{actor}|DATASET|{dataset_id}|{epoch}|{nonce}|{payload}"
    signature = hmac.new(_key(), message.encode(), hashlib.sha256).hexdigest()
    with identity_connect(application_name="c1_native_dataset_pdp") as conn:
        if operation in ("SAVE", "STATE"):
            conn.execute("SET TRANSACTION READ WRITE")
        return conn.execute(
            "SELECT ca_studio.c1_native_dataset_pdp(%s::uuid,%s::uuid,%s::bigint,%s::uuid,%s,%s)",
            (actor, dataset_id, epoch, nonce, payload, signature),
        ).fetchone()[0]


def sql_dataset_context(actor, dataset_id, connection_id=None):
    result = dataset_pdp(actor, dataset_id, "RESOLVE")
    if result.get("success") is not True:
        if result.get("code") == "ROW_ACCESS_SOURCE_UNSUPPORTED":
            return None
        if result.get("code") == "NATIVE_CONNECTION_INACTIVE":
            raise ValueError("NATIVE_CONNECTION_INACTIVE")
        raise PermissionError("DATA_STUDIO_FORBIDDEN")
    context = result["data"]
    if connection_id is not None and str(connection_id) != context["connection_id"]:
        raise PermissionError("DATA_STUDIO_FORBIDDEN")
    return context


def recheck_sql_dataset(actor, dataset_id, context):
    if dataset_pdp(actor, dataset_id, "RECHECK", token=context["token"]).get("success") is not True:
        raise PermissionError("DATA_STUDIO_FORBIDDEN")


def sql_dataset_columns(kind, target, source):
    if kind == "postgresql":
        from app.connectors.postgresql_adapter import _connect, _object_metadata
        connect, metadata = _connect, _object_metadata
    elif kind == "sqlserver":
        from app.connectors.sqlserver import open_readonly_connection, _dataset_columns
        connect, metadata = open_readonly_connection, _dataset_columns
    else:
        raise ValueError("ROW_ACCESS_SOURCE_UNSUPPORTED")
    with closing(connect(target)) as connection, closing(connection.cursor()) as cursor:
        return metadata(cursor, source)


def check_pdp_column(actor, dataset_id, column):
    context = sql_dataset_context(actor, dataset_id)
    if context is None:
        raise ValueError("ROW_ACCESS_SOURCE_UNSUPPORTED")
    target = _runtime_body(context, context["connection_id"])
    with _source_policy():
        _, columns, _ = sql_dataset_columns(target["connector_type"], _target(target), context["source"])
    text_column_predicate(RowRestriction(True, column), columns, target["connector_type"])
    recheck_sql_dataset(actor, dataset_id, context)
    return context["connection_version"]


def _pdp_body(keys):
    _mutating()
    request.max_content_length = 1_800_000
    body = request.get_json(silent=True)
    if (not isinstance(body, dict) or body.keys() != keys
            or type(body["expected_version"]) is not int or not 0 <= body["expected_version"] < 2147483647):
        raise ValueError("ROW_ACCESS_POLICY_INVALID")
    return body


@native_connections_bp.route("/datasets/<uuid:dataset_id>/row-access/draft", methods=["GET", "PUT"])
def dataset_pdp_draft(dataset_id):
    actor = _principal()
    if request.method == "GET":
        return _result(dataset_pdp(actor, dataset_id, "GET"))
    body = _pdp_body({"column", "grants", "expected_version"})
    policy = validate_policy_spec({"column": body["column"], "grants": body["grants"]})
    draft = dataset_pdp(actor, dataset_id, "GET")
    if draft.get("success") is not True:
        return _result(draft)
    if draft["data"]["version"] != body["expected_version"] or draft["data"]["active"]:
        return _respond({"success": False, "code": "ROW_ACCESS_VERSION_CONFLICT"}, 409)
    version = check_pdp_column(actor, dataset_id, policy["column"])
    return _result(dataset_pdp(actor, dataset_id, "SAVE", expected_version=body["expected_version"],
                               connection_version=version, policy=policy))


@native_connections_bp.post("/datasets/<uuid:dataset_id>/row-access/state")
def dataset_pdp_state(dataset_id):
    actor = _principal()
    body = _pdp_body({"active", "expected_version"})
    if type(body["active"]) is not bool or body["expected_version"] < 1:
        raise ValueError("ROW_ACCESS_POLICY_INVALID")
    extra = {}
    if body["active"]:
        draft = dataset_pdp(actor, dataset_id, "GET")
        if draft.get("success") is not True:
            return _result(draft)
        if draft["data"]["version"] != body["expected_version"]:
            return _respond({"success": False, "code": "ROW_ACCESS_VERSION_CONFLICT"}, 409)
        extra["connection_version"] = check_pdp_column(actor, dataset_id, draft["data"]["column"])
    return _result(dataset_pdp(actor, dataset_id, "STATE", **body, **extra))


@native_connections_bp.get("/datasets/<uuid:dataset_id>/row-access/directory")
def dataset_pdp_directory(dataset_id):
    actor = _principal()
    principal_type = request.args.get("principal_type")
    search = request.args.get("search", "")
    page = request.args.get("page", type=int)
    if (set(request.args) - {"principal_type", "search", "page"} or principal_type not in ("USER", "GROUP")
            or len(search) > 100 or page is None or not 1 <= page <= 100):
        raise ValueError("ROW_ACCESS_POLICY_INVALID")
    return _result(dataset_pdp(actor, dataset_id, "DIRECTORY", principal_type=principal_type, search=search, page=page))


@native_connections_bp.get("/sharing/<kind>/<uuid:object_id>")
def source_sharing(kind, object_id):
    actor = _principal()
    if kind not in ("CONNECTION", "DATASET", "PIPELINE", "DASHBOARD"):
        raise ValueError("NATIVE_DATASET_INPUT_INVALID")
    command = {"action": "GET"}
    if request.args:
        principal_type = request.args.get("principal_type")
        search = request.args.get("search", "").strip()
        fields = {"principal_type", "search"}
        if request.args.get("purpose") == "transfer" and kind in ("CONNECTION", "DATASET") and principal_type == "USER":
            fields.add("purpose")
        if (set(request.args) != fields or principal_type not in ("USER", "GROUP")
                or not 2 <= len(search) <= 100):
            raise ValueError("NATIVE_DATASET_INPUT_INVALID")
        command = {"action": "DIRECTORY", "principal_type": principal_type, "search": search}
        if "purpose" in fields:
            command["purpose"] = "transfer"
    payload = json.dumps(command, separators=(",", ":"), ensure_ascii=False)
    epoch, nonce = int(time.time()), uuid.uuid4()
    message = f"studio-source-sharing-v1|{actor}|{kind}|{object_id}|{epoch}|{nonce}|{payload}"
    signature = hmac.new(_key(), message.encode(), hashlib.sha256).hexdigest()
    with identity_connect(application_name="c1_native_source_sharing") as conn:
        result = conn.execute(
            "SELECT ca_studio.c1_native_source_sharing(%s::uuid,%s,%s::uuid,%s::bigint,%s::uuid,%s,%s)",
            (actor, kind, object_id, epoch, nonce, payload, signature),
        ).fetchone()[0]
    return _result(result)


@native_connections_bp.get("/connector-capabilities")
def connector_catalog():
    _principal()
    resolve("postgresql")
    return _respond({"success": True, "data": capabilities()})


@native_connections_bp.post("/test")
def test():
    _principal()
    _mutating()
    with _source_policy():
        if not _test(_body(native=True)):
            return _respond({"success": False, "code": "NATIVE_CONNECTION_TEST_FAILED"}, 400)
    return _respond({"success": True})


@native_connections_bp.route("", methods=["POST"])
@native_connections_bp.route("/<uuid:connection_id>", methods=["PATCH"])
def save(connection_id=None):
    actor = _principal()
    _mutating()
    checked = call(actor, "CHECK", connection_id) if connection_id else None
    if checked and checked.get("success") is not True:
        return _result(checked)
    with _source_policy():
        body = _body(editing=bool(checked), native=True)
        if checked and checked["connector_type"] != body["connector_type"]:
            raise ValueError("CONNECTOR_TYPE_IMMUTABLE")
        validation_body = {**body, "password": body.get("password") or "UNCHANGED_SECRET"}
        resolve(body["connector_type"]).validate_target(_target(validation_body))

    connection_id = connection_id or uuid.uuid4()
    fields = {k: v for k, v in body.items() if k != "password"}
    fields.setdefault("encrypt_transport", True)
    fields.setdefault("trust_server_certificate", False)
    fields.setdefault("connection_timeout_seconds", 10)
    fields.setdefault("server_port", {"postgresql": 5432, "sqlserver": 1433, "typesense": 443, "bigquery": 443, "azure_sql": 1433, "mysql": 3306, "mariadb": 3306, "redshift": 5439}[body["connector_type"]])
    if body.get("password"):
        nonce = os.urandom(12)
        encrypted = AESGCM(_vault_key()).encrypt(
            nonce, body["password"].encode(), _credential_context(connection_id)
        )
        fields.update(nonce_hex=nonce.hex(), ciphertext_hex=encrypted.hex())
    if checked:
        fields["version"] = checked["version"]
    return _result(call(actor, "EDIT" if checked else "CREATE", connection_id, fields=fields), 200 if checked else 201)


@native_connections_bp.patch("/<uuid:connection_id>/active")
def set_active(connection_id):
    actor = _principal()
    _mutating()
    body = request.get_json(silent=True)
    if not isinstance(body, dict) or set(body) != {"is_active"} or type(body["is_active"]) is not bool:
        raise ValueError("INVALID_STATUS")
    if not body["is_active"]:
        return _result(runtime_call(actor, "DEACTIVATE", connection_id))
    record = runtime_call(actor, "ACTIVATION_TARGET", connection_id)
    if record.get("success") is not True:
        return _result(record)
    with _source_policy():
        if not _test(_runtime_body(record, connection_id)):
            return _respond({"success": False, "code": "NATIVE_CONNECTION_TEST_FAILED"}, 400)
    return _result(runtime_call(actor, "ACTIVATE", connection_id, record["version"]))


@native_connections_bp.get("/<uuid:connection_id>/sources")
def browse_sources(connection_id):
    actor = _principal()
    if set(request.args) - {"q", "offset", "dataset"} or any(len(request.args.getlist(k)) != 1 for k in request.args):
        raise ValueError("DATASET_SEARCH_INVALID")
    query = request.args.get("q", "")
    raw_offset = request.args.get("offset", "0")
    if len(query) > 128 or not raw_offset.isascii() or not raw_offset.isdecimal() or len(raw_offset) > 6:
        raise ValueError("DATASET_SEARCH_INVALID")
    offset = int(raw_offset)
    if offset > 100000:
        raise ValueError("DATASET_SEARCH_INVALID")
    record = runtime_call(actor, "SOURCE_TARGET", connection_id)
    if record.get("success") is not True:
        return _result(record)
    body = _runtime_body(record, connection_id)
    with _source_policy():
        connector = resolve(body["connector_type"])
        if "dataset" in request.args:
            if body["connector_type"] != "bigquery" or not request.args["dataset"]:
                raise ValueError("DATASET_SEARCH_INVALID")
            data = connector.browse(_target(body), query, offset, 50, dataset=request.args["dataset"])
        else:
            data = connector.browse(_target(body), query, offset, 50)
    check = runtime_call(actor, "CHECK_SOURCE", connection_id, record["version"])
    return _respond({"success": True, "data": data}) if check.get("success") is True else _result(check)


def _source_selection(body):
    if (not isinstance(body, dict) or set(body) != {"schema", "name", "type"}
            or not all(isinstance(body[key], str) and body[key].strip() and len(body[key]) <= 255
                       and "\x00" not in body[key] for key in ("schema", "name"))
            or body["type"] not in ("BASE TABLE", "VIEW")):
        raise ValueError("DATASET_SOURCE_INVALID")
    return body


def _preview(actor, connection_id, source, page, dataset_id=None, *, filters=None, sort=None):
    if type(page) is not int or not 1 <= page <= 2000:
        raise ValueError("DATASET_PAGE_INVALID")
    record = runtime_call(actor, "SOURCE_TARGET", connection_id)
    if record.get("success") is not True:
        return _result(record)
    target = _runtime_body(record, connection_id)
    with _source_policy():
        data = resolve(target["connector_type"]).preview(_target(target), source, page, filters, sort)
    check = runtime_call(actor, "CHECK_SOURCE", connection_id, record["version"])
    if check.get("success") is not True:
        return _result(check)
    if dataset_id:
        check = dataset_call(actor, "GET", connection_id, dataset_id)
        if check.get("success") is not True:
            return _result(check)
    return _respond({"success": True, "data": data})


@native_connections_bp.post("/<uuid:connection_id>/source-preview")
def preview_source(connection_id):
    actor = _principal()
    _mutating()
    body = request.get_json(silent=True)
    if not isinstance(body, dict) or set(body) != {"schema", "name", "type", "page"}:
        raise ValueError("DATASET_SOURCE_INVALID")
    source = _source_selection({key: body[key] for key in ("schema", "name", "type")})
    return _preview(actor, connection_id, source, body["page"])


@native_connections_bp.post("/<uuid:connection_id>/sql-query-preview")
def preview_sql_query(connection_id):
    actor = _principal()
    _mutating()
    if not _query_enabled('PREVIEW'):
        return _respond({'success': False, 'code': 'QUERY_PREVIEW_DISABLED'}, 503)
    body = request.get_json(silent=True)
    if not isinstance(body, dict) or set(body) != {'query'}:
        raise ValueError('QUERY_INPUT_INVALID')
    from app.services.studio_source_query_validation import validate_source_query
    validate_source_query(body['query'], 'sqlserver')
    record = runtime_call(actor, 'SOURCE_TARGET', connection_id)
    if record.get('success') is not True:
        return _result(record)
    target = _runtime_body(record, connection_id)
    if target.get('connector_type') != 'sqlserver':
        raise ValueError('QUERY_SOURCE_UNSUPPORTED')
    if production_queries():
        from app.services.studio_local_sqlserver_query import verify_local_base_tables
        pin = approved_connections().get(str(connection_id))
        if pin and target.get('login_username') != pin:
            return _respond({'success': False, 'code': 'QUERY_CONNECTION_NOT_ENABLED'}, 403)
        with _source_policy():
            verify_local_base_tables(_target(target), body['query'])
    from app.services.studio_native_sqlserver_preview import preview
    data = preview(_target(target), body['query'])
    check = runtime_call(actor, 'CHECK_SOURCE', connection_id, record['version'])
    if check.get('success') is not True:
        return _result(check)
    return _respond({'success': True, 'data': data})


@native_connections_bp.post('/<uuid:connection_id>/sql-query-datasets')
def save_sql_query_dataset(connection_id):
    actor = _principal()
    _mutating()
    if (not _query_enabled('SAVE')
            or not _query_enabled('PREVIEW')):
        return _respond({'success': False, 'code': 'QUERY_DATASET_NOT_READY'}, 503)
    allowed = approved_connections()
    if str(connection_id) not in allowed and not production_queries():
        return _respond({'success': False, 'code': 'QUERY_CONNECTION_NOT_ENABLED'}, 403)
    body = request.get_json(silent=True)
    if (not isinstance(body, dict) or set(body) != {'dataset_name', 'description', 'query'}
            or not isinstance(body['dataset_name'], str) or not 1 <= len(body['dataset_name'].strip()) <= 150
            or not isinstance(body['description'], str) or len(body['description']) > 1000):
        raise ValueError('DATASET_QUERY_INPUT_INVALID')
    from app.services.studio_source_query_validation import validate_stored_sqlserver_query
    validate_stored_sqlserver_query(body['query'])
    record = runtime_call(actor, 'SOURCE_TARGET', connection_id)
    if record.get('success') is not True:
        return _result(record)
    target = _runtime_body(record, connection_id)
    if target.get('connector_type') != 'sqlserver':
        raise ValueError('QUERY_SOURCE_UNSUPPORTED')
    from app.services.studio_local_sqlserver_query import verify_local_base_tables
    if allowed.get(str(connection_id)) and target.get('login_username') != allowed[str(connection_id)]:
        return _respond({'success': False, 'code': 'QUERY_CONNECTION_NOT_ENABLED'}, 403)
    with _source_policy():
        verify_local_base_tables(_target(target), body['query'])
    from app.services.studio_native_sqlserver_preview import preview
    preview(_target(target), body['query'])
    check = runtime_call(actor, 'CHECK_SOURCE', connection_id, record['version'])
    if check.get('success') is not True:
        return _result(check)
    from app.services.studio_native_sqlserver_query import create
    result = create(actor, uuid.uuid4(), connection_id, record['version'], body['dataset_name'], body['description'], body['query'])
    return _result(result, 201)


@native_connections_bp.route('/stored-datasets/<uuid:dataset_id>/sql-query', methods=['GET', 'PUT'])
def stored_sql_query(dataset_id):
    actor = _principal()
    if not _query_enabled('SAVE'):
        return _respond({'success': False, 'code': 'QUERY_DATASET_NOT_READY'}, 503)
    from app.services.studio_native_sqlserver_query import edit
    current = edit(actor, dataset_id, 'GET')
    if current.get('success') is not True:
        return _result(current)
    connection = current['data']['connection_id']
    allowed = approved_connections()
    if connection.lower() not in allowed and not production_queries():
        return _respond({'success': False, 'code': 'QUERY_CONNECTION_NOT_ENABLED'}, 403)
    if request.method == 'GET':
        return _result(current)
    _mutating()
    body = request.get_json(silent=True)
    if (not isinstance(body, dict) or set(body) != {'query', 'expected_version'}
            or type(body['expected_version']) is not int or body['expected_version'] < 1):
        raise ValueError('DATASET_QUERY_INPUT_INVALID')
    from app.services.studio_local_sqlserver_query import verify_local_base_tables
    record = runtime_call(actor, 'SOURCE_TARGET', connection)
    if record.get('success') is not True:
        return _result(record)
    target = _runtime_body(record, connection)
    if target.get('connector_type') != 'sqlserver':
        raise ValueError('QUERY_SOURCE_UNSUPPORTED')
    if allowed.get(connection.lower()) and target.get('login_username') != allowed[connection.lower()]:
        return _respond({'success': False, 'code': 'QUERY_CONNECTION_NOT_ENABLED'}, 403)
    with _source_policy():
        verify_local_base_tables(_target(target), body['query'])
    from app.services.studio_native_sqlserver_preview import preview
    preview(_target(target), body['query'])
    check = runtime_call(actor, 'CHECK_SOURCE', connection, record['version'])
    if check.get('success') is not True:
        return _result(check)
    return _result(edit(actor, dataset_id, 'UPDATE', expected_version=body['expected_version'], query=body['query']))


@native_connections_bp.get('/<uuid:connection_id>/sql-query-columns')
def query_columns(connection_id):
    actor = _principal()
    if not _query_enabled('PREVIEW'):
        return _respond({'success': False, 'code': 'QUERY_PREVIEW_DISABLED'}, 503)
    if set(request.args) != {'schema', 'name', 'type'} or any(len(request.args.getlist(k)) != 1 for k in request.args):
        raise ValueError('DATASET_SOURCE_INVALID')
    source = _source_selection({key: request.args[key] for key in ('schema', 'name', 'type')})
    record = runtime_call(actor, 'SOURCE_TARGET', connection_id)
    if record.get('success') is not True:
        return _result(record)
    target = _runtime_body(record, connection_id)
    if target.get('connector_type') != 'sqlserver':
        raise ValueError('QUERY_SOURCE_UNSUPPORTED')
    with _source_policy():
        _, columns, _ = sql_dataset_columns('sqlserver', _target(target), source)
    check = runtime_call(actor, 'CHECK_SOURCE', connection_id, record['version'])
    return _respond({'success': True, 'data': {'columns': columns}}) if check.get('success') is True else _result(check)


@native_connections_bp.get('/<uuid:connection_id>/sql-query-column-search')
def query_column_search(connection_id):
    actor = _principal()
    if not _query_enabled('PREVIEW'):
        return _respond({'success': False, 'code': 'QUERY_PREVIEW_DISABLED'}, 503)
    if set(request.args) - {'q', 'schema', 'table'} or any(len(request.args.getlist(key)) > 1 for key in request.args):
        raise ValueError('QUERY_METADATA_INVALID')
    query = request.args.get('q', '')
    table = request.args.get('table', '')
    schema = request.args.get('schema', '')
    if (len(query) > 128 or '\x00' in query or len(table) > 128 or len(schema) > 128
            or '\x00' in table or '\x00' in schema or (schema and not table)):
        raise ValueError('QUERY_METADATA_INVALID')
    record = runtime_call(actor, 'SOURCE_TARGET', connection_id)
    if record.get('success') is not True:
        return _result(record)
    target = _runtime_body(record, connection_id)
    if target.get('connector_type') != 'sqlserver':
        raise ValueError('QUERY_SOURCE_UNSUPPORTED')
    from app.connectors.sqlserver import open_readonly_connection
    escaped = query.replace('\\', '\\\\').replace('%', '\\%').replace('_', '\\_').replace('[', '\\[')
    quote = lambda value: '[' + value.replace(']', ']]') + ']'
    relation = ((quote(schema) + '.' if schema else '') + quote(table)) if table else None
    with _source_policy(), closing(open_readonly_connection(_target(target))) as db, closing(db.cursor()) as cursor:
        db.timeout = min(_target(target).timeout, 30)
        cursor.execute("SELECT TOP (50) s.name,o.name,c.name FROM sys.columns AS c "
            "JOIN sys.objects AS o ON o.object_id=c.object_id JOIN sys.schemas AS s ON s.schema_id=o.schema_id "
            "WHERE o.type IN ('U','V') AND o.is_ms_shipped=0 AND s.name NOT IN ('sys','INFORMATION_SCHEMA') "
            "AND HAS_PERMS_BY_NAME(QUOTENAME(s.name)+'.'+QUOTENAME(o.name), 'OBJECT', 'SELECT')=1 "
            "AND c.name LIKE ? ESCAPE '\\' AND (? IS NULL OR o.object_id=OBJECT_ID(?)) "
            "ORDER BY c.name,s.name,o.name,c.column_id", escaped + '%', relation, relation)
        rows = cursor.fetchmany(50)
    check = runtime_call(actor, 'CHECK_SOURCE', connection_id, record['version'])
    if check.get('success') is not True:
        return _result(check)
    return _respond({'success': True, 'data': {'items': [{'schema': str(row[0]), 'table': str(row[1]), 'name': str(row[2])} for row in rows]}})


@native_connections_bp.get("/<uuid:connection_id>/direct-datasets")
def list_direct_datasets(connection_id):
    return _result(dataset_call(_principal(), "LIST", connection_id))


def _save_relation_dataset(actor, connection_id, *, stored=False):
    _mutating()
    body = request.get_json(silent=True)
    if (not isinstance(body, dict) or set(body) - {"dataset_name", "source", "description"}
            or not isinstance(body.get("dataset_name"), str) or not 1 <= len(body["dataset_name"].strip()) <= 150
            or not isinstance(body.get("description", ""), str) or len(body.get("description", "")) > 1000):
        raise ValueError("DATASET_SOURCE_INVALID")
    source = _source_selection(body.get("source"))
    record = runtime_call(actor, "SOURCE_TARGET", connection_id)
    if record.get("success") is not True:
        return _result(record)
    target = _runtime_body(record, connection_id)
    if target["connector_type"] in ("azure_sql", "mysql", "mariadb", "redshift"):
        raise ValueError("RELATIONAL_DATASET_NOT_SUPPORTED")
    if stored and target["connector_type"] not in ("postgresql", "sqlserver"):
        raise ValueError("DATASET_SOURCE_INVALID")
    with _source_policy():
        if not resolve(target["connector_type"]).object_exists(_target(target), source):
            raise ValueError("DATASET_SOURCE_INVALID")
    fields = {
        "dataset_name": body["dataset_name"].strip(), "source_schema": source["schema"],
        "source_name": source["name"], "source_type": source["type"], "connection_version": record["version"],
    }
    if body.get("description"):
        fields["description"] = body["description"].strip()
    if stored:
        return _result(studio_native_stored.call(actor, "CREATE", uuid.uuid4(),
            fields={**fields, "connection_id": str(connection_id)}), 201)
    return _result(dataset_call(actor, "SAVE", connection_id, uuid.uuid4(), fields=fields), 201)


@native_connections_bp.post("/<uuid:connection_id>/direct-datasets")
def save_direct_dataset(connection_id):
    return _save_relation_dataset(_principal(), connection_id)


def _stored_enabled():
    return os.getenv("C1_STUDIO_NATIVE_PIPELINE_DIRECT") == "YES_LOCAL_ONLY"


def _stored_disabled():
    return _respond({"success": False, "code": "NATIVE_STORED_TRIAL_DISABLED"}, 503)


@native_connections_bp.post("/<uuid:connection_id>/stored-datasets")
def save_stored_dataset(connection_id):
    actor = _principal()
    return _save_relation_dataset(actor, connection_id, stored=True) if _stored_enabled() else _stored_disabled()


@native_connections_bp.get("/stored-datasets")
def list_stored_datasets():
    actor = _principal()
    if not _stored_enabled():
        return _stored_disabled()
    visibility = request.args.get("visibility", "active")
    if visibility not in ("active", "archived", "all"):
        raise ValueError("NATIVE_DATASET_INPUT_INVALID")
    if visibility != "active":
        result = studio_native_stored.call(actor, "LIST", fields={"visibility": visibility})
    else:
        result = studio_native_stored.call(actor, "LIST")
    if result.get("success") is True:
        for item in result["data"]:
            if item.get("source_schema") is None and item.get("source_name") is None:
                item.update(source_schema="__coreanalytics_query__", source_name="SQL Query")
    return _result(result)


@native_connections_bp.get("/stored-jobs")
@native_connections_bp.get("/stored-jobs/<uuid:run_id>")
def stored_jobs(run_id=None):
    actor = _principal()
    if not _stored_enabled():
        return _stored_disabled()
    epoch, nonce = int(time.time()), uuid.uuid4()
    message = f"studio-stored-jobs-v1|{actor}|{run_id or '*'}|{epoch}|{nonce}"
    signature = hmac.new(_key(), message.encode(), hashlib.sha256).hexdigest()
    with identity_connect(application_name="c1_native_stored_jobs") as conn:
        result = conn.execute(
            "SELECT ca_studio.c1_native_stored_jobs(%s::uuid,%s::uuid,%s::bigint,%s::uuid,%s)",
            (actor, run_id, epoch, nonce, signature),
        ).fetchone()[0]
    if not isinstance(result, dict) or result.get("success") is not True:
        return _respond({"success": False, "code": "STORED_JOB_ACCESS_DENIED"}, 403)
    rows = result.get("data")
    if not isinstance(rows, list) or (run_id is not None and len(rows) != 1):
        raise RuntimeError("STORED_JOB_HISTORY_UNAVAILABLE")
    return _respond({"success": True, "data": rows[0] if run_id is not None else rows})


@native_connections_bp.post("/stored-datasets/<uuid:dataset_id>/refresh")
def refresh_stored_dataset(dataset_id):
    actor = _principal()
    if not _stored_enabled():
        return _stored_disabled()
    _mutating()
    body = request.get_json(silent=True)
    if not isinstance(body, dict) or set(body) != {"request_id"} or not isinstance(body["request_id"], str):
        raise ValueError("DATASET_REFRESH_REQUEST_INVALID")
    try:
        request_id = str(uuid.UUID(body["request_id"]))
    except ValueError:
        raise ValueError("DATASET_REFRESH_REQUEST_INVALID") from None
    return _result(studio_native_stored.call(actor, "REFRESH", dataset_id, fields={"request_id": request_id}), 202)


@native_connections_bp.get("/stored-datasets/<uuid:dataset_id>/preview")
def preview_stored_dataset(dataset_id):
    actor = _principal()
    if not _stored_enabled():
        return _stored_disabled()
    raw_page = request.args.get("page", "1")
    if set(request.args) - {"page"} or len(request.args.getlist("page")) > 1 or not raw_page.isascii() or not raw_page.isdigit() or len(raw_page) > 10:
        raise ValueError("DATASET_PAGE_INVALID")
    return _respond({"success": True, "data": studio_native_stored.preview(actor, str(dataset_id), int(raw_page))})


@native_connections_bp.post("/<uuid:connection_id>/direct-datasets/<uuid:dataset_id>/preview")
def preview_direct_dataset(connection_id, dataset_id):
    actor = _principal()
    _mutating()
    body = request.get_json(silent=True)
    if (not isinstance(body, dict) or type(body.get("page")) is not int or not 1 <= body["page"] <= 2000
            or set(body) - {"page", "filters", "sort"}
            or not isinstance(body.get("filters", {}), dict)):
        raise ValueError("DATASET_PAGE_INVALID")
    context = sql_dataset_context(actor, dataset_id, connection_id)
    if context is not None:
        target = _runtime_body(context, connection_id)
        restriction = parse_resolved_policy(context["restriction"])
        with _source_policy():
            data = resolve(target["connector_type"]).preview(
                _target(target), context["source"], body["page"], body.get("filters"), body.get("sort"),
                row_access=restriction)
        recheck_sql_dataset(actor, dataset_id, context)
        return _respond({"success": True, "data": data})
    record = dataset_call(actor, "GET", connection_id, dataset_id)
    if record.get("success") is not True:
        return _result(record)
    definition = record["data"][0]
    source = _source_selection({key: definition[key] for key in ("schema", "name", "type")})
    return _preview(actor, connection_id, source, body["page"], dataset_id,
                    filters=body.get("filters"), sort=body.get("sort"))


@native_connections_bp.post("/<uuid:connection_id>/direct-datasets/<uuid:dataset_id>/filter-values")
def filter_direct_dataset(connection_id, dataset_id):
    actor = _principal()
    _mutating()
    body = request.get_json(silent=True)
    if not isinstance(body, dict) or set(body) != {"column", "search", "offset", "filters"}:
        raise ValueError("DATASET_FILTER_INVALID")
    context = sql_dataset_context(actor, dataset_id, connection_id)
    if context is not None:
        target = _runtime_body(context, connection_id)
        restriction = parse_resolved_policy(context["restriction"])
        with _source_policy():
            data = resolve(target["connector_type"]).filter_values(
                _target(target), context["source"], body["column"], body["search"], body["offset"], body["filters"],
                row_access=restriction)
        recheck_sql_dataset(actor, dataset_id, context)
        return _respond({"success": True, "data": data})
    definition = dataset_call(actor, "GET", connection_id, dataset_id)
    if definition.get("success") is not True:
        return _result(definition)
    source = _source_selection({key: definition["data"][0][key] for key in ("schema", "name", "type")})
    record = runtime_call(actor, "SOURCE_TARGET", connection_id)
    if record.get("success") is not True:
        return _result(record)
    target = _runtime_body(record, connection_id)
    with _source_policy():
        data = resolve(target["connector_type"]).filter_values(
            _target(target), source, body["column"], body["search"], body["offset"], body["filters"])
    check = runtime_call(actor, "CHECK_SOURCE", connection_id, record["version"])
    if check.get("success") is not True:
        return _result(check)
    check = dataset_call(actor, "GET", connection_id, dataset_id)
    return _respond({"success": True, "data": data}) if check.get("success") is True else _result(check)
