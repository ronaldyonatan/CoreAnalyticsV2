"""Session-authenticated PostgreSQL pipeline drafts for the local trial."""
import hashlib
import hmac
import json
import os
import stat
from pathlib import Path
import time
import uuid

from flask import Blueprint, request
from psycopg.errors import CheckViolation

from app.connectors.registry import resolve
from app.routes.c1_studio_native_connections_api import (
    _principal, _runtime_body, _source_policy, recheck_sql_dataset, sql_dataset_context,
)
from app.routes.c1_studio_native_preview_api import _key, _respond
from app.routes.studio_connections_api import _mutating, _target
from app.services.identity_pg_connection import identity_connect
from app.services.studio_pipelines import validate_document
from app.services.studio_batch_bindings import validate_batch_graph
from app.services.studio_row_access_policy import parse_resolved_policy
from app.services.studio_spark_preview import spark_graph_preview
from app.services import studio_native_stored
from app.services.studio_pipeline_pg_outputs import NativePipelineOutputs
from app.services.studio_parquet_outputs import preview_output
from app.services.studio_pipelines import PipelineError

pipeline_drafts_bp = Blueprint("c1_pipeline_drafts", __name__, url_prefix="/api/studio/native-pipeline-drafts")


@pipeline_drafts_bp.before_request
def enabled():
    if os.getenv("C1_STUDIO_NATIVE_PIPELINE_DRAFTS") != "YES_LOCAL_ONLY":
        return _respond({"success": False, "code": "PIPELINE_DRAFT_DISABLED"}, 503)


@pipeline_drafts_bp.errorhandler(PermissionError)
def denied(exc):
    return _respond({"success": False, "code": "PIPELINE_ACCESS_DENIED"}, 401 if str(exc) == "AUTH_REQUIRED" else 403)


@pipeline_drafts_bp.errorhandler(PipelineError)
def pipeline_error(exc):
    return _respond({"success": False, "code": str(exc)}, exc.http_status)


@pipeline_drafts_bp.errorhandler(ValueError)
def invalid(exc):
    code = str(exc)
    if not code.isascii() or not code.replace("_", "").isalnum() or code != code.upper():
        code = "PIPELINE_INPUT_INVALID"
    return _respond({"success": False, "code": code}, 400)


@pipeline_drafts_bp.errorhandler(Exception)
def unavailable(exc):
    if isinstance(exc, CheckViolation) and exc.diag.constraint_name == "native_pipeline_archived":
        return _respond({"success": False, "code": "PIPELINE_ARCHIVED"}, 409)
    return _respond({"success": False, "code": "PIPELINE_METADATA_UNAVAILABLE"}, 503)


def gateway(actor, action, object_id=None, **values):
    payload = json.dumps({"action": action, **values}, separators=(",", ":"), ensure_ascii=True, allow_nan=False)
    epoch, nonce = int(time.time()), uuid.uuid4()
    context = f"{actor}|PIPELINE|{object_id or '*'}|{epoch}|{nonce}"
    signature = hmac.new(_key(), f"studio-pipeline-draft-v1|{context}|{payload}".encode(), hashlib.sha256).hexdigest()
    with identity_connect(application_name="c1_pipeline_drafts") as conn:
        if action in ("CREATE", "UPDATE"):
            conn.execute("SET TRANSACTION READ WRITE")
        result = conn.execute(
            "SELECT ca_studio.c1_native_pipeline_draft(%s::uuid,%s::uuid,%s::bigint,%s::uuid,%s,%s)",
            (actor, object_id, epoch, nonce, payload, signature),
        ).fetchone()[0]
    if not isinstance(result, dict):
        raise RuntimeError("PIPELINE_METADATA_UNAVAILABLE")
    if not result.get("success"):
        code = result.get("code", "PIPELINE_METADATA_UNAVAILABLE")
        status = 403 if code == "PIPELINE_ACCESS_DENIED" else 409
        return _respond({"success": False, "code": code}, status)
    data = result["data"] if action == "LIST" else {k: v for k, v in result.items() if k != "success"}
    return _respond({"success": True, "data": data}, 201 if action == "CREATE" else 200)


@pipeline_drafts_bp.get("")
def index():
    actor = _principal()
    if request.args.get("include_archive") == "1":
        return archive_gateway(actor, "LIST")
    return gateway(actor, "LIST")


def archive_gateway(actor, action, pipeline_id=None, **fields):
    payload = json.dumps({"action": action, **fields}, separators=(",", ":"))
    epoch, nonce = int(time.time()), uuid.uuid4()
    context = f"{actor}|PIPELINE|{pipeline_id or '*'}|{epoch}|{nonce}"
    signature = hmac.new(_key(), f"studio-pipeline-archive-v1|{context}|{payload}".encode(), hashlib.sha256).hexdigest()
    with identity_connect(application_name="c1_pipeline_archive") as conn:
        if action != "LIST":
            conn.execute("SET TRANSACTION READ WRITE")
        result = conn.execute(
            "SELECT ca_studio.c1_native_pipeline_archive(%s::uuid,%s::uuid,%s::bigint,%s::uuid,%s,%s)",
            (actor, pipeline_id, epoch, nonce, payload, signature),
        ).fetchone()[0]
    if not isinstance(result, dict):
        raise RuntimeError("PIPELINE_METADATA_UNAVAILABLE")
    status = 200 if result.get("success") else 403 if result.get("code") == "PIPELINE_ACCESS_DENIED" else 409
    return _respond(result, status)


@pipeline_drafts_bp.post("/<uuid:pipeline_id>/archive")
def change_archive(pipeline_id):
    actor = _principal()
    _mutating()
    body = request.get_json(silent=True)
    if (not isinstance(body, dict) or set(body) != {"archived", "expected_version"}
            or type(body["archived"]) is not bool
            or type(body["expected_version"]) is not int or not 1 <= body["expected_version"] <= 2147483647):
        raise ValueError("PIPELINE_INPUT_INVALID")
    return archive_gateway(actor, "ARCHIVE" if body["archived"] else "RESTORE", pipeline_id,
                           expected_version=body["expected_version"])


@pipeline_drafts_bp.get("/imported")
@pipeline_drafts_bp.get("/imported/<uuid:pipeline_id>")
def imported_pipeline(pipeline_id=None):
    actor = _principal()
    epoch, nonce = int(time.time()), uuid.uuid4()
    message = f"{actor}|PIPELINE|{pipeline_id or '*'}|{epoch}|{nonce}"
    signature = hmac.new(_key(), message.encode(), hashlib.sha256).hexdigest()
    with identity_connect(application_name="c1_pipeline_snapshot") as connection:
        result = connection.execute(
            "SELECT ca_studio.c1_native_pipeline_snapshot_read(%s::uuid,%s::uuid,%s::bigint,%s::uuid,%s)",
            (actor, pipeline_id, epoch, nonce, signature),
        ).fetchone()[0]
    if not isinstance(result, dict) or result.get("success") is not True:
        raise PermissionError("PIPELINE_ACCESS_DENIED")
    if pipeline_id is not None:
        result["data"]["document"] = validate_document(result["data"]["document"])
    return _respond(result)


def _files():
    if not os.getenv("STUDIO_FILE_SOURCE_ROOT") or os.getenv("C1_STUDIO_NATIVE_PIPELINE_DIRECT") != "YES_LOCAL_ONLY" or os.getenv("CA_SHARED_SLOT"):
        raise ValueError("FILE_STORAGE_UNAVAILABLE")
    from app.services import studio_file_sources
    return studio_file_sources


@pipeline_drafts_bp.post("/files")
@pipeline_drafts_bp.post("/files/<uuid:source_id>/replace")
def upload_file(source_id=None):
    from werkzeug.exceptions import RequestEntityTooLarge
    actor = _principal()
    _mutating()
    store = _files()
    request.max_content_length = int(os.getenv("STUDIO_FILE_UPLOAD_MAX_BYTES", 20*1024*1024)) + 65536
    try:
        if len(request.files.getlist("file")) != 1 or set(request.files) != {"file"} or set(request.form) - {"options", "reusable"}:
            raise ValueError("FILE_UPLOAD_INVALID")
        reusable = request.form.get("reusable", "false")
        if reusable not in ("true", "false"):
            raise ValueError("FILE_OPTIONS_INVALID")
        options = json.loads(request.form.get("options", "{}"))
        data = store.upload(actor, request.files["file"], options, reusable == "true", source_id)
    except RequestEntityTooLarge:
        return _respond({"success":False,"code":"FILE_UPLOAD_TOO_LARGE"},413)
    return _respond({"success":True,"data":data},201)


@pipeline_drafts_bp.get("/files/<uuid:source_id>")
def file_detail(source_id):
    from app.integration_runtime.files import inspect
    actor = _principal()
    store = _files()
    meta = store.get(actor, source_id)
    preview = inspect(store.directory(actor, source_id)/meta["generation"],meta["kind"],meta["options"])
    return _respond({"success":True,"data":{**store.public(meta),"preview":preview}})


@pipeline_drafts_bp.post("/sample-preview")
def sample_preview():
    actor = _principal()
    _mutating()
    request.max_content_length = 512_000
    graph = request.get_json(silent=True)
    validate_batch_graph(graph)
    direct_enabled = os.getenv("C1_STUDIO_NATIVE_PIPELINE_DIRECT") == "YES_LOCAL_ONLY"
    if any(source["kind"] not in ("fixed", "dataset", "file") for source in graph["sources"]) or any(
        "destination" in output for output in graph["outputs"]
    ):
        raise ValueError("PIPELINE_NATIVE_SOURCE_UNAVAILABLE")

    bindings = {}
    parquet_bindings = {}
    # Resolve authorized catalog identities on the server, never accept a client path.
    stored_ids = set()
    output_ids = set()
    if direct_enabled and any(source["kind"] == "dataset" for source in graph["sources"]):
        stored_catalog = studio_native_stored.call(actor, "LIST")
        if stored_catalog.get("success") is True:
            stored_ids = {str(row["dataset_id"]) for row in stored_catalog["data"]}
        if os.getenv("C1_STUDIO_NATIVE_PIPELINE_OUTPUTS") == "YES_LOCAL_ONLY":
            output_ids = {str(row["output_version_id"]) for row in NativePipelineOutputs().outputs(actor)}
    for source in graph["sources"]:
        if source["kind"] != "dataset":
            continue
        if not direct_enabled:
            raise ValueError("PIPELINE_NATIVE_SOURCE_UNAVAILABLE")
        dataset_id = str(uuid.UUID(source["dataset_id"]))
        if dataset_id in bindings or dataset_id in parquet_bindings:
            continue
        if dataset_id in stored_ids and dataset_id in output_ids:
            raise ValueError("PIPELINE_NATIVE_SOURCE_UNAVAILABLE")
        if dataset_id in stored_ids or dataset_id in output_ids:
            store = studio_native_stored.SnapshotStore() if dataset_id in stored_ids else NativePipelineOutputs()
            before = store.output(actor, dataset_id)
            sample = preview_output(actor, dataset_id, 1, store=store, recheck=True)
            if store.output(actor, dataset_id) != before:
                raise ValueError("PARQUET_VERSION_MISMATCH")
            parquet_bindings[dataset_id] = (store, before, sample)
            continue
        context = sql_dataset_context(actor, dataset_id)
        if context is None:
            raise ValueError("PIPELINE_NATIVE_SOURCE_UNAVAILABLE")
        body = _runtime_body(context, context["connection_id"])
        bindings[dataset_id] = (context, body)

    samples = []
    has_more = False
    with _source_policy():
        for source in graph["sources"]:
            if source["kind"] == "file":
                from app.integration_runtime.files import inspect
                file = _files().bind(actor, source)
                sample = inspect(Path(file["path"]),file["format"],file["options"])
                if len(sample["columns"]) > 30:
                    raise ValueError("FILE_PREVIEW_COLUMN_LIMIT")
                samples.append({"id":source["id"], "columns":[c["name"] for c in sample["columns"]],
                                "rows":[[None if v is None else str(v)[:256] for v in row] for row in sample["rows"][:50]]})
                has_more |= sample["has_more"] or len(sample["rows"]) > 50
                continue
            if source["kind"] == "fixed":
                samples.append({key:source[key] for key in ("id", "columns", "rows")})
                continue
            dataset_id = str(uuid.UUID(source["dataset_id"]))
            if dataset_id in parquet_bindings:
                _, _, sample = parquet_bindings[dataset_id]
                # Match the existing bounded sample contract: at most 30 columns/50 rows.
                samples.append({"id":source["id"],"columns":[item["name"] for item in sample["preview_columns"]],"rows":sample["rows"]})
                has_more |= bool(sample["has_more"])
                continue
            context, body = bindings[dataset_id]
            restriction = parse_resolved_policy(context["restriction"])
            sample = resolve(body["connector_type"]).preview(
                _target(body), context["source"], 1, {}, None, row_access=restriction)
            samples.append({"id":source["id"],"columns":[item["name"] for item in sample["preview_columns"]],"rows":sample["rows"]})
            has_more |= bool(sample["has_more"])

    result = spark_graph_preview(samples, graph["nodes"], graph["outputs"])
    for dataset_id, (context, _) in bindings.items():
        recheck_sql_dataset(actor, dataset_id, context)
    for dataset_id, (store, before, _) in parquet_bindings.items():
        if store.output(actor, dataset_id) != before:
            raise ValueError("PARQUET_VERSION_MISMATCH")
    result["has_more"] = bool(result.get("has_more")) or has_more
    for output in result.get("outputs", []):
        output["has_more"] = bool(output.get("has_more")) or has_more
    return _respond({"success": True, "data": result})


def _job_progress(actor, run_id):
    root = os.getenv("STUDIO_PIPELINE_PROGRESS_ROOT")
    if not root:
        return {}
    try:
        path = Path(root) / f".flow-{run_id}.json"
        with os.fdopen(os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK), "rb") as stream:
            if not stat.S_ISREG(os.fstat(stream.fileno()).st_mode):
                return {}
            raw = stream.read(65537)
        if len(raw) > 65536:
            return {}
        status = json.loads(raw)
        if status.get("actor") != actor or not isinstance(status.get("nodes"), dict):
            return {}
        return {
            node: {"phase": entry["phase"], "rows": {
                port: count for port, count in entry["rows"].items()
                if len(port) <= 128 and type(count) is int and 0 <= count <= 2**53-1
            }}
            for node, entry in status["nodes"].items()
            if 0 < len(node) <= 80 and isinstance(entry, dict)
            and entry.get("phase") in ("READING", "PROCESSING", "WRITING", "COMPLETE")
            and isinstance(entry.get("rows"), dict)
        }
    except (OSError, ValueError, AttributeError):
        return {}


@pipeline_drafts_bp.get("/jobs")
@pipeline_drafts_bp.get("/jobs/<uuid:run_id>")
def jobs(run_id=None):
    actor = _principal()
    epoch, nonce = int(time.time()), uuid.uuid4()
    message = f"studio-pipeline-jobs-v1|{actor}|{run_id or '*'}|{epoch}|{nonce}"
    signature = hmac.new(_key(), message.encode(), hashlib.sha256).hexdigest()
    with identity_connect(application_name="c1_pipeline_jobs") as conn:
        result = conn.execute(
            "SELECT ca_studio.c1_native_pipeline_jobs(%s::uuid,%s::uuid,%s::bigint,%s::uuid,%s)",
            (actor, run_id, epoch, nonce, signature),
        ).fetchone()[0]
    if not isinstance(result, dict) or result.get("success") is not True:
        return _respond({"success": False, "code": "PIPELINE_JOB_ACCESS_DENIED"}, 403)
    data = result.get("data")
    if not isinstance(data, list) or (run_id is not None and len(data) != 1):
        raise RuntimeError("PIPELINE_METADATA_UNAVAILABLE")
    if run_id is not None and request.args.get("progress") == "1":
        data[0]["progress"] = _job_progress(actor, run_id)
    return _respond({"success": True, "data": data[0] if run_id is not None else data})


@pipeline_drafts_bp.post("/jobs/<uuid:run_id>/cancel")
def cancel(run_id):
    if os.getenv("C1_STUDIO_NATIVE_PIPELINE_RUNTIME") != "YES_LOCAL_ONLY":
        return _respond({"success": False, "code": "PIPELINE_NATIVE_RUNTIME_UNAVAILABLE"}, 503)
    actor = _principal()
    _mutating()
    body = request.get_json(silent=True)
    if not isinstance(body, dict) or body:
        raise ValueError("PIPELINE_INPUT_INVALID")
    epoch, nonce = int(time.time()), uuid.uuid4()
    message = f"studio-pipeline-cancel-v1|{actor}|{run_id}|{epoch}|{nonce}"
    signature = hmac.new(_key(), message.encode(), hashlib.sha256).hexdigest()
    with identity_connect(application_name="c1_pipeline_cancel") as conn:
        conn.execute("SET TRANSACTION READ WRITE")
        result = conn.execute(
            "SELECT ca_studio.c1_native_pipeline_cancel(%s::uuid,%s::uuid,%s::bigint,%s::uuid,%s)",
            (actor, run_id, epoch, nonce, signature),
        ).fetchone()[0]
    if not isinstance(result, dict):
        raise RuntimeError("PIPELINE_METADATA_UNAVAILABLE")
    if result.get("success") is not True:
        code = result.get("code", "PIPELINE_METADATA_UNAVAILABLE")
        return _respond({"success": False, "code": code}, 403 if code == "PIPELINE_ACCESS_DENIED" else 409)
    return _respond({"success": True, "data": {"run_id": result["run_id"], "status": result["status"]}})


@pipeline_drafts_bp.get("/<uuid:pipeline_id>")
def get(pipeline_id):
    return gateway(_principal(), "GET", pipeline_id)


@pipeline_drafts_bp.post("")
def create():
    return save(None)


@pipeline_drafts_bp.put("/<uuid:pipeline_id>")
def update(pipeline_id):
    return save(pipeline_id)


def save(pipeline_id):
    actor = _principal()
    _mutating()
    body = request.get_json(silent=True)
    if not isinstance(body, dict) or set(body) != {"name", "document", "expected_version"}:
        raise ValueError("PIPELINE_INPUT_INVALID")
    name, version = body["name"], body["expected_version"]
    if not isinstance(name, str) or not 1 <= len(name.strip()) <= 150 or type(version) is not int or not 0 <= version < 2147483647:
        raise ValueError("PIPELINE_INPUT_INVALID")
    if pipeline_id is None and version != 0:
        raise ValueError("PIPELINE_VERSION_CONFLICT")
    document = validate_document(body["document"])
    if document["graph"] is not None:
        validate_batch_graph(document["graph"])
        for source in document["graph"]["sources"]:
            if source["kind"] == "file":
                _files().bind(actor, source)
        allowed_sources = ("fixed", "dataset", "file") if os.getenv("C1_STUDIO_NATIVE_PIPELINE_DIRECT") == "YES_LOCAL_ONLY" else ("fixed",)
        if (any(source["kind"] not in allowed_sources for source in document["graph"]["sources"])
                or (any("destination" in output for output in document["graph"]["outputs"])
                    and os.getenv("C1_STUDIO_NATIVE_PIPELINE_DIRECT") != "YES_LOCAL_ONLY")):
            raise ValueError("PIPELINE_NATIVE_SOURCE_UNAVAILABLE")
    return gateway(actor, "UPDATE" if pipeline_id else "CREATE", pipeline_id or uuid.uuid4(),
                   name=name.strip(), document=document, expected_version=version)


@pipeline_drafts_bp.post("/<uuid:pipeline_id>/runs")
def submit(pipeline_id):
    if os.getenv("C1_STUDIO_NATIVE_PIPELINE_RUNTIME") != "YES_LOCAL_ONLY":
        return _respond({"success": False, "code": "PIPELINE_NATIVE_RUNTIME_UNAVAILABLE"}, 503)
    actor = _principal()
    _mutating()
    body = request.get_json(silent=True)
    if (not isinstance(body, dict) or set(body) != {"version", "request_id"}
            or type(body["version"]) is not int or not 1 <= body["version"] <= 2147483647):
        raise ValueError("PIPELINE_INPUT_INVALID")
    try:
        request_id = uuid.UUID(body["request_id"])
    except (ValueError, TypeError, AttributeError):
        raise ValueError("PIPELINE_INPUT_INVALID") from None
    epoch, nonce = int(time.time()), uuid.uuid4()
    context = f"{actor}|PIPELINE|{pipeline_id}|{epoch}|{nonce}"
    message = f"studio-pipeline-submit-v1|{context}|{body['version']}|{request_id}"
    signature = hmac.new(_key(), message.encode(), hashlib.sha256).hexdigest()
    with identity_connect(application_name="c1_pipeline_submit") as conn:
        conn.execute("SET TRANSACTION READ WRITE")
        result = conn.execute(
            "SELECT ca_studio.c1_native_pipeline_submit(%s::uuid,%s::uuid,%s::integer,%s::uuid,%s::bigint,%s::uuid,%s)",
            (actor, pipeline_id, body["version"], request_id, epoch, nonce, signature),
        ).fetchone()[0]
    if not isinstance(result, dict):
        raise RuntimeError("PIPELINE_METADATA_UNAVAILABLE")
    if result.get("success") is not True:
        code = result.get("code", "PIPELINE_METADATA_UNAVAILABLE")
        return _respond({"success": False, "code": code}, 403 if code == "PIPELINE_ACCESS_DENIED" else 409)
    return _respond({"success": True, "data": {"run_id": result["run_id"], "status": result["status"]}}, 202)
