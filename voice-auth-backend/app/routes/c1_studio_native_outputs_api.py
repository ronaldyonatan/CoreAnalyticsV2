"""Opt-in endpoints for authorized native Parquet outputs."""
import os

from flask import Blueprint, request

from app.routes.c1_studio_native_connections_api import _principal
from app.routes.c1_studio_native_preview_api import _respond
from app.routes.studio_connections_api import _mutating
from app.services.studio_parquet_outputs import MAX_PAGE, preview_output
from app.services.studio_pipeline_pg_outputs import NativePipelineOutputs
from app.services.studio_pipelines import PipelineError

native_outputs_bp = Blueprint("c1_native_outputs", __name__, url_prefix="/api/studio/native-pipeline-outputs")
_store = NativePipelineOutputs()


@native_outputs_bp.before_request
def enabled():
    if os.getenv("C1_STUDIO_NATIVE_PIPELINE_OUTPUTS") != "YES_LOCAL_ONLY":
        return _respond({"success": False, "code": "PIPELINE_NATIVE_OUTPUTS_DISABLED"}, 503)


@native_outputs_bp.errorhandler(PermissionError)
def denied(exc):
    return _respond({"success": False, "code": "AUTH_REQUIRED" if str(exc) == "AUTH_REQUIRED" else "DATA_STUDIO_FORBIDDEN"},
                    401 if str(exc) == "AUTH_REQUIRED" else 403)


@native_outputs_bp.errorhandler(PipelineError)
def pipeline_error(exc):
    return _respond({"success": False, "code": str(exc)}, exc.http_status)


@native_outputs_bp.errorhandler(Exception)
def unavailable(exc):
    return _respond({"success": False, "code": "PIPELINE_METADATA_UNAVAILABLE"}, 503)


@native_outputs_bp.get("")
def index():
    actor = _principal()
    if set(request.args) - {"visibility"} or request.args.getlist("visibility") not in ([], ["archived"]):
        raise PipelineError("PIPELINE_OUTPUT_VISIBILITY_INVALID")
    allowed = {"output_version_id", "output_name", "row_count", "created_at", "run_id", "pipeline_id", "pipeline_name", "version", "private_output", "owner_name",
               "archived", "effective_role"}
    outputs = _store.outputs(actor, archived=True) if request.args else _store.outputs(actor)
    rows = [{key: value for key, value in row.items() if key in allowed} for row in outputs]
    return _respond({"success": True, "data": rows})


@native_outputs_bp.patch("/<uuid:output_id>/archive")
def change_archive(output_id):
    actor = _principal()
    _mutating()
    request.max_content_length = 1024
    body = request.get_json(silent=True)
    if not isinstance(body, dict) or set(body) != {"action"} or body["action"] not in ("ARCHIVE", "RESTORE"):
        raise PipelineError("PIPELINE_OUTPUT_ARCHIVE_INVALID")
    _store.archive(actor, str(output_id), restore=body["action"] == "RESTORE")
    return _respond({"success": True})


@native_outputs_bp.get("/<uuid:output_id>/preview")
def preview(output_id):
    actor = _principal()
    if set(request.args) - {"page"} or len(request.args.getlist("page")) > 1:
        raise PipelineError("PARQUET_PAGE_INVALID")
    raw = request.args.get("page", "1")
    if not raw.isascii() or not raw.isdecimal() or len(raw) > 10 or not 1 <= int(raw) <= MAX_PAGE:
        raise PipelineError("PARQUET_PAGE_INVALID")
    data = preview_output(actor, str(output_id), int(raw), store=_store, recheck=True)
    return _respond({"success": True, "data": data})
