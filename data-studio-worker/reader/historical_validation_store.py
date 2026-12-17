"""Worker adapter for private validation jobs; not enabled by default."""
import hashlib
import json
import shutil
import threading
from contextlib import ExitStack, contextmanager
from pathlib import Path
from uuid import uuid4

from parquet_reader import build_output_index, safe_file, validate_request
from server import artifact_root
from historical_review_artifact import build_review_artifact
from historical_artifact_lock import artifact_lock
from historical_retention import remove_superseded
from oss_parquet_storage import candidates_enabled, finish_activation


class HistoricalStore:
    def __init__(self, connect, root, audits, storage=None, lease_seconds=300):
        if not 30 <= lease_seconds <= 600:
            raise ValueError('VALIDATION_LEASE_INVALID')
        self.connect, self.root, self.audits, self.storage = connect, root, audits, storage
        self.lease_seconds, self.worker = lease_seconds, str(uuid4())

    def query(self, sql, params):
        # A fresh transaction per call also allows heartbeat during a long scan.
        with self.connect() as conn:
            return conn.execute(sql, params).fetchone()[0]

    def claim(self):
        result = self.query('SELECT ca_studio.historical_validation_claim(%s::uuid,%s)',(self.worker,self.lease_seconds))
        if not result.get('success'):
            raise RuntimeError(result.get('code','VALIDATION_CLAIM_FAILED'))
        return result['data']

    def ping(self):
        if not self.query('SELECT ca_studio.historical_validation_worker_ping(%s::uuid)',(self.worker,)):
            raise RuntimeError('VALIDATION_WORKER_UNAVAILABLE')
        if self.storage is not None:
            (Path(self.root) / '.worker-heartbeat').touch(mode=0o600)

    def retire_one(self):
        if self.storage is not None and candidates_enabled():
            with self.connect() as conn:
                released = conn.execute('SELECT ca_studio.oss_candidate_cleanup()').fetchone()[0]
                if released:
                    self.storage.retire_dataset_output(str(released))
                    return True
        result=self.query('SELECT ca_studio.historical_validation_retire_claim(%s::uuid)',(self.worker,))
        if not result.get('success'): raise RuntimeError('VALIDATION_RETIRE_UNAVAILABLE')
        item=result.get('data')
        if item is None: return False
        if self.storage is None:
            remove_superseded(self.root,self.audits.root,item['run_id'],item['output_version_id'])
        else:
            with artifact_lock(self.audits.root, item['output_version_id'], exclusive=True):
                self.storage.retire_dataset_output(item['run_id'])
        if not self.query('SELECT ca_studio.historical_validation_retire_finish(%s::uuid,%s::uuid)',(self.worker,item['output_version_id'])):
            raise RuntimeError('VALIDATION_RETIRE_UNAVAILABLE')
        return True

    def heartbeat(self, job):
        if job.get('mode') == 'setup':
            return self.query('SELECT ca_studio.historical_validation_setup_heartbeat(%s::uuid,%s,%s::uuid,%s)',
                              (job['dataset_id'],job['generation'],self.worker,self.lease_seconds))
        return self.query('SELECT ca_studio.historical_validation_heartbeat(%s::uuid,%s::uuid,%s,%s::uuid,%s)',
                          (job['dataset_id'],job['candidate']['output_version_id'],job['generation'],self.worker,self.lease_seconds))

    @contextmanager
    def pinned_artifacts(self, job):
        stop = threading.Event()
        def renew():
            while not stop.wait(self.lease_seconds / 3):
                try:
                    self.ping()
                    if not self.heartbeat(job): return
                except Exception:
                    return
        thread = threading.Thread(target=renew,daemon=True)
        thread.start()
        try:
            with ExitStack() as stack:
                for output_id in sorted({job['active']['output_version_id'],job['candidate']['output_version_id']}):
                    stack.enter_context(artifact_lock(self.audits.root,output_id))
                dirs = []
                for snapshot in (job['active'],job['candidate']):
                    run,node,_ = validate_request({'run_id':snapshot['run_id'],'node_id':snapshot['output_node_id'],'page':1})
                    storage = self.storage
                    if (storage is not None and candidates_enabled() and snapshot is job['candidate']
                            and job.get('mode') != 'setup'):
                        digest = self.query('SELECT ca_studio.oss_candidate_digest(%s::uuid)',(run,))
                        if digest:
                            storage = storage.candidates(digest)
                    materialized = stack.enter_context(artifact_root(self.root,storage,run,node))
                    root = Path(materialized).resolve()
                    schema, _, count = build_output_index(str(root),run,node)
                    expected = snapshot['schema_json']
                    if isinstance(expected,str): expected=json.loads(expected)
                    canonical = lambda obj: json.dumps(obj,sort_keys=True,separators=(',',':'),allow_nan=False).encode()
                    if count != snapshot['row_count'] or hashlib.sha256(canonical(schema)).digest() != hashlib.sha256(canonical(expected)).digest():
                        raise ValueError('VALIDATION_VERSION_MISMATCH')
                    run_dir = safe_file(root,root/run)
                    manifest = json.loads((run_dir/'manifest.json').read_text(encoding='utf-8'))
                    indices = [i for i,item in enumerate(manifest['outputs']) if item.get('id') == node]
                    if len(indices)!=1: raise ValueError('VALIDATION_OUTPUT_INVALID')
                    dirs.append(safe_file(root,run_dir/('output-'+str(indices[0]))))
                yield tuple(dirs)
        finally:
            stop.set()
            thread.join()

    def staged_audit(self, job):
        return self.audits.stage()

    def setup_finish(self,job,ok):
        return self.query('SELECT ca_studio.historical_validation_setup_finish(%s::uuid,%s,%s::uuid,%s)',
                          (job['dataset_id'],job['generation'],self.worker,ok))

    def build_review(self, job, active, candidate, audit_path):
        schema=job['candidate']['schema_json']
        if isinstance(schema,str): schema=json.loads(schema)
        review=build_review_artifact(active,candidate,job['keys'],job['date_column'],job['cutoff'],self.root,schema,audit_path)
        if self.storage is not None and review['materialized']:
            # The consumed version must be readable through the same OSS path
            # as charts before its identifier can be committed to PostgreSQL.
            run = Path(self.root) / review['run_id']
            try:
                manifest = json.loads((run / 'manifest.json').read_text(encoding='utf-8'))
                self.storage.publish(run, manifest)
                with artifact_root(self.root, self.storage, review['run_id'], review['output_node_id']) as remote:
                    actual, _, count = build_output_index(remote, review['run_id'], review['output_node_id'])
                    if actual != schema or count != review['row_count']:
                        raise ValueError('VALIDATION_REVIEW_VERSION_MISMATCH')
            except BaseException:
                # Remote objects may have been committed despite a timeout;
                # retain them for a DB-aware collector rather than deleting.
                shutil.rmtree(run)
                raise
            # The remote manifest is committed and verified; never accumulate
            # a duplicate Parquet copy on the worker's scratch filesystem.
            shutil.rmtree(run)
        review['output_version_id']=str(uuid4())
        return review

    def discard_review(self, review):
        # The run ID is generated by the builder, never accepted from a request.
        run_id=str(__import__('uuid').UUID(review['run_id']))
        target=Path(self.root).resolve()/run_id
        if target.is_symlink() or target.parent!=Path(self.root).resolve(): raise ValueError('VALIDATION_REVIEW_PATH_INVALID')
        if self.storage is None or target.exists():
            shutil.rmtree(target)

    def complete(self, job, counts, audit, review):
        receipt = audit.receipt()
        sql = 'SELECT ca_studio.historical_validation_worker_complete(%s::uuid,%s::uuid,%s::uuid,%s,%s::uuid,%s::jsonb,%s::uuid,%s,%s,%s::uuid,%s::uuid,%s)'
        params = (job['dataset_id'],job['active']['output_version_id'],job['candidate']['output_version_id'],job['generation'],self.worker,
                  json.dumps(counts,separators=(',',':')),receipt['audit_id'],receipt['sha256'],receipt['size_bytes'],review['run_id'],review['output_version_id'],review['row_count'])
        with self.connect() as conn:
            completed = conn.execute(sql, params).fetchone()[0]
            if completed and not any(counts.values()) and self.storage is not None and candidates_enabled():
                finish_activation(conn, self.storage, job['candidate']['output_version_id'])
            return completed

    def fail(self, job, error):
        # Do not persist exception messages, which may contain private data.
        return self.query('SELECT ca_studio.historical_validation_worker_fail(%s::uuid,%s::uuid,%s,%s::uuid)',
            (job['dataset_id'],job['candidate']['output_version_id'],job['generation'],self.worker))
