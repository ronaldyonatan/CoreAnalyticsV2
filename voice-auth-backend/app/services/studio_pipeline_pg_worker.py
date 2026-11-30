"""Restricted PostgreSQL queue adapter for the native pipeline dispatcher.

A dedicated worker connection and explicit function grants are prerequisites.
This module does not enable the dispatcher or grant any database privilege.
"""
import json
import threading
import uuid

from psycopg.types.json import Jsonb

from app.services.studio_pipelines import PipelineError, validate_document


class PipelinePgWorker:
    def __init__(self, connect, *, lease_seconds=60, stored_ingest=False):
        if type(lease_seconds) is not int or not 5 <= lease_seconds <= 300:
            raise ValueError("PIPELINE_LEASE_INVALID")
        self.connect = connect
        self.lease_seconds = lease_seconds
        self.stored_ingest = stored_ingest
        self._leases = {}
        self._source_snapshots = {}
        self._destination_snapshots = {}
        self._lock = threading.RLock()

    @staticmethod
    def _uuid(value):
        try:
            return str(uuid.UUID(str(value)))
        except (ValueError, TypeError, AttributeError):
            raise PipelineError("PIPELINE_ID_INVALID") from None

    def _execute(self, statement, params):
        try:
            with self.connect() as conn:
                return conn.execute(statement, params).fetchone()
        except Exception as exc:
            if getattr(exc, "sqlstate", None) == "P0001" and str(getattr(getattr(exc, "diag", None), "message_primary", "")) == "PIPELINE_LEASE_LOST":
                raise PipelineError("PIPELINE_LEASE_LOST", 409) from None
            raise PipelineError("PIPELINE_METADATA_UNAVAILABLE", 503) from None

    def claim(self, worker_id):
        worker = self._uuid(worker_id)
        with self._lock:
            if self._leases:
                raise PipelineError("PIPELINE_WORKER_ALREADY_CLAIMED", 409)
            for recovery, function in (
                (True, "ca_studio.c1_pipeline_claim_recovery"),
                (False, "ca_studio.c1_pipeline_claim"),
            ):
                arguments = "%s::uuid,%s::integer,true" if self.stored_ingest else "%s::uuid,%s::integer"
                row = self._execute(f"SELECT * FROM {function}({arguments})", (worker, self.lease_seconds))
                if row is None:
                    continue
                run_id, generation, actor, pipeline_id, version = row
                run_id = self._uuid(run_id)
                try:
                    result = self._execute(
                        "SELECT ca_studio.c1_pipeline_leased_document(%s::uuid,%s::uuid,%s::bigint)",
                        (run_id, worker, generation),
                    )
                    document = validate_document(result[0])
                    if document["graph"] is None:
                        raise ValueError("PIPELINE_NOT_READY")
                except Exception:
                    self._execute(
                        "SELECT ca_studio.c1_pipeline_complete(%s::uuid,%s::uuid,%s::bigint,%s,%s::jsonb,%s)",
                        (run_id, worker, generation, "FAILED", None, "PIPELINE_NOT_READY"),
                    )
                    raise PipelineError("PIPELINE_NOT_READY", 409) from None
                self._leases[run_id] = (worker, generation)
                self._source_snapshots[run_id] = {}
                self._destination_snapshots[run_id] = {}
                return {
                    "has_job": True, "run_id": run_id, "pipeline_id": self._uuid(pipeline_id),
                    "requested_by": self._uuid(actor), "version": version,
                    "graph_json": json.dumps(document, ensure_ascii=False, allow_nan=False),
                    "is_recovery": recovery, "cancel_requested": False,
                }
            return {"has_job": False}

    def _lease(self, worker_id, run_id):
        worker, run_id = self._uuid(worker_id), self._uuid(run_id)
        lease = self._leases.get(run_id)
        if lease is None or lease[0] != worker:
            raise PipelineError("PIPELINE_LEASE_LOST", 409)
        return run_id, worker, lease[1]

    def authorize_pipeline(self, actor, pipeline_id, run_id, worker_id):
        # The database resolves actor and pipeline from the leased job.
        self._uuid(actor)
        self._uuid(pipeline_id)
        with self._lock:
            run, worker, generation = self._lease(worker_id, run_id)
            row = self._execute(
                "SELECT ca_studio.c1_pipeline_execution_authorize(%s::uuid,%s::uuid,%s::bigint)",
                (run, worker, generation),
            )
            if row[0] is not True:
                raise PermissionError("DATA_STUDIO_FORBIDDEN")
            for dataset, expected in list(self._source_snapshots.get(run, {}).items()):
                if self.direct_source(worker, run, dataset) != expected:
                    raise PermissionError('DATA_STUDIO_FORBIDDEN')

            for connection in list(self._destination_snapshots.get(run,{})):
                self.destination_target(worker_id,run_id,connection)

    def destination_target(self, worker_id, run_id, connection_id):
        connection_id=self._uuid(connection_id)
        with self._lock:
            run,worker,generation=self._lease(worker_id,run_id)
            row=self._execute("SELECT ca_studio.c1_pipeline_destination_target(%s::uuid,%s::uuid,%s::bigint,%s::uuid)",
                              (run,worker,generation,connection_id))
            result=row[0] if row else None
            if not isinstance(result,dict) or result.get('success') is not True:
                raise PermissionError('DESTINATION_CONNECTION_DENIED')
            snapshots=self._destination_snapshots[run]
            if connection_id in snapshots and snapshots[connection_id]!=result:
                raise PermissionError('DESTINATION_CONNECTION_CHANGED')
            snapshots[connection_id]=result
            return result

    def direct_source(self, worker_id, run_id, dataset_id):
        dataset = self._uuid(dataset_id)
        with self._lock:
            run, worker, generation = self._lease(worker_id, run_id)
            row = self._execute(
                "SELECT ca_studio.c1_pipeline_direct_source(%s::uuid,%s::uuid,%s::bigint,%s::uuid)",
                (run, worker, generation, dataset),
            )
        result = row[0] if row else None
        if not isinstance(result, dict) or result.get('success') is not True or not isinstance(result.get('data'), dict):
            raise PermissionError('DATASET_NOT_FOUND')
        metadata = result['data']
        with self._lock:
            snapshots = self._source_snapshots.get(run)
            if snapshots is None:
                raise PipelineError('PIPELINE_LEASE_LOST', 409)
            previous = snapshots.get(dataset)
            if previous is not None and previous != metadata:
                raise PermissionError('DATA_STUDIO_FORBIDDEN')
            snapshots[dataset] = metadata.copy()
        return metadata

    def direct_source_target(self, worker_id, run_id, dataset_id, dataset_version, connection_version):
        dataset = self._uuid(dataset_id)
        if any(type(version) is not int or version < 1 for version in (dataset_version, connection_version)):
            raise PipelineError('PIPELINE_VERSION_INVALID')
        with self._lock:
            run, worker, generation = self._lease(worker_id, run_id)
            row = self._execute(
                "SELECT ca_studio.c1_pipeline_direct_source_target(%s::uuid,%s::uuid,%s::bigint,%s::uuid,%s::integer,%s::integer)",
                (run, worker, generation, dataset, dataset_version, connection_version),
            )
        result = row[0] if row else None
        if not isinstance(result, dict) or result.get('success') is not True:
            raise PermissionError('DATASET_NOT_FOUND')
        return result


    def heartbeat(self, worker_id, run_id):
        with self._lock:
            run, worker, generation = self._lease(worker_id, run_id)
            row = self._execute(
                "SELECT ca_studio.c1_pipeline_heartbeat(%s::uuid,%s::uuid,%s::bigint,%s::integer)",
                (run, worker, generation, self.lease_seconds),
            )
            return {"cancel_requested": row[0]}

    def release_claim(self, worker_id, run_id):
        """Drop the dispatcher's local claim. PostgreSQL still owns recovery."""
        run, worker = self._uuid(run_id), self._uuid(worker_id)
        with self._lock:
            lease = self._leases.get(run)
            if lease is not None and lease[0] == worker:
                del self._leases[run]
                self._source_snapshots.pop(run, None)
                self._destination_snapshots.pop(run, None)

    def complete(self, worker_id, run_id, status, outputs=None, error_code=None):
        if status not in ("SUCCEEDED", "FAILED", "CANCELLED"):
            raise PipelineError("PIPELINE_STATUS_INVALID")
        if status != "SUCCEEDED" and outputs:
            raise PipelineError("PIPELINE_OUTPUT_INVALID")
        manifest = Jsonb({"outputs": outputs or []}) if status == "SUCCEEDED" else None
        with self._lock:
            run, worker, generation = self._lease(worker_id, run_id)
            row = self._execute(
                "SELECT ca_studio.c1_pipeline_complete(%s::uuid,%s::uuid,%s::bigint,%s,%s::jsonb,%s)",
                (run, worker, generation, status, manifest, error_code),
            )
            self.release_claim(worker, run)
            return {"status": row[0]}
