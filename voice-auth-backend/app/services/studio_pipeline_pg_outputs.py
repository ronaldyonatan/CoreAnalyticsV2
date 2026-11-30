"""Signed access to native pipeline output metadata and archive management."""
import hashlib
import hmac
import time
import uuid

from app.routes.c1_studio_native_preview_api import _key
from app.services.identity_pg_connection import identity_connect
from app.services.studio_pipelines import PipelineError, identifier


class NativePipelineOutputs:
    def _call(self, actor, action, output_id=None):
        actor = identifier(actor)
        output_id = identifier(output_id) if output_id is not None else None
        epoch, nonce = int(time.time()), uuid.uuid4()
        message = f"studio-pipeline-dataset-v1|{actor}|{output_id or '*'}|{action}|{epoch}|{nonce}"
        signature = hmac.new(_key(), message.encode(), hashlib.sha256).hexdigest()
        try:
            with identity_connect(application_name="c1_pipeline_output_catalog") as conn:
                if action in ("ARCHIVE", "RESTORE"):
                    conn.execute("SET TRANSACTION READ WRITE")
                result = conn.execute(
                    "SELECT ca_studio.c1_pipeline_dataset_catalog(%s::uuid,%s::uuid,%s,%s::bigint,%s::uuid,%s)",
                    (actor, output_id, action, epoch, nonce, signature),
                ).fetchone()[0]
        except Exception:
            raise PipelineError("PIPELINE_METADATA_UNAVAILABLE", 503) from None
        if not isinstance(result, dict) or result.get("success") is not True:
            if isinstance(result, dict) and result.get("code") == "NATIVE_DATASET_USED_BY_CHART":
                raise PipelineError("NATIVE_DATASET_USED_BY_CHART", 409)
            raise PipelineError("PIPELINE_OUTPUT_ACCESS_DENIED", 403)
        rows = result.get("data")
        if not isinstance(rows, list) or (action == "READ" and len(rows) != 1):
            raise PipelineError("PIPELINE_METADATA_UNAVAILABLE", 503)
        return rows

    def outputs(self, actor, *, archived=False):
        return self._call(actor, "ARCHIVED" if archived else "ACTIVE")

    def output(self, actor, output_id):
        return self._call(actor, "READ", output_id)[0]

    def archive(self, actor, output_id, *, restore=False):
        self._call(actor, "RESTORE" if restore else "ARCHIVE", output_id)
