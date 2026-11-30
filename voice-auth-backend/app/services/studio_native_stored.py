"""Signed catalog and refresh operations for native materialized datasets."""
import hashlib
import hmac
import json
import time
import uuid

from app.routes.c1_studio_native_preview_api import _key
from app.services.identity_pg_connection import identity_connect
from app.services.studio_parquet_outputs import preview_output
from app.services.studio_pipelines import PipelineError


def call(actor, action, dataset_id=None, *, fields=None):
    payload = json.dumps({"action": action, **(fields or {})}, separators=(",", ":"), allow_nan=False)
    epoch, nonce = int(time.time()), uuid.uuid4()
    message = f"studio-native-stored-v1|{uuid.UUID(actor)}|DATASET|{dataset_id or '*'}|{epoch}|{nonce}|{payload}"
    signature = hmac.new(_key(), message.encode(), hashlib.sha256).hexdigest()
    with identity_connect(application_name="c1_native_stored_ingest") as conn:
        if action in ("CREATE", "REFRESH"):
            conn.execute("SET TRANSACTION READ WRITE")
        result = conn.execute(
            "SELECT ca_studio.c1_native_stored_dataset(%s::uuid,%s::uuid,%s::bigint,%s::uuid,%s,%s)",
            (actor, dataset_id, epoch, nonce, payload, signature),
        ).fetchone()[0]
    if not isinstance(result, dict):
        raise PipelineError("NATIVE_DATASET_INVALID_RESPONSE", 503)
    return result


class SnapshotStore:
    def __init__(self):
        self.snapshot = None

    def output(self, actor, dataset_id):
        result = call(actor, "SNAPSHOT", dataset_id)
        if result.get("success") is not True:
            code = result["code"]
            raise PipelineError(code, 403 if code == "NATIVE_DATASET_ACCESS_DENIED" else 409)
        record = result["data"]
        if self.snapshot is not None and self.snapshot != record:
            raise PipelineError("PARQUET_VERSION_MISMATCH", 409)
        self.snapshot = record
        return record


def preview(actor, dataset_id, page):
    return preview_output(actor, dataset_id, page, store=SnapshotStore(), recheck=True)
