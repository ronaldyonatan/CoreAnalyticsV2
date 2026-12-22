"""One ephemeral worker, one fixed Studio identity, one turn in the local pool."""
import fcntl
import json
import shutil
from contextlib import contextmanager
from pathlib import Path
import os
import sys
from uuid import UUID


def check_binding(conn):
    from local_profile import DATABASE, WORKER
    row = conn.execute('SELECT current_database(),session_user,current_user,public.studio_worker_bound(%s)',
                       (UUID(os.environ['CA_POOL_TENANT']),)).fetchone()
    if row != (DATABASE, WORKER, WORKER, True):
        raise RuntimeError('Unexpected worker binding')


class StorageGuard:
    """One tenant writer at a time. Count the complete artifact before PostgreSQL publication."""
    def __init__(self, root, audits, connect):
        self.root = Path(root).resolve(strict=True)
        self.audit = Path(audits).resolve(strict=True)
        self.connect = connect
        self.limit = int(os.environ['CA_QUOTA_BYTES'])
        if self.limit <= 0:
            raise ValueError('Invalid quota')

    @contextmanager
    def writer(self):
        # Both writers see the same Parquet volume, including after an agent restart.
        fd = os.open(self.root, os.O_RDONLY | os.O_DIRECTORY)
        try:
            fcntl.flock(fd, fcntl.LOCK_EX)
            yield self
        finally:
            os.close(fd)

    def usage(self, scratch=None):
        with self.connect() as db:
            check_binding(db)
            total = db.execute('SELECT pg_database_size(current_database())').fetchone()[0]
        # Like du -sk, use allocated blocks, including directory blocks. The
        # progress mount and the current window's temporary chunks are not published.
        stack = [self.root, self.audit]
        while stack:
            path = stack.pop()
            total += path.stat().st_blocks*512
            with os.scandir(path) as entries:
                for entry in entries:
                    if (path==self.root and entry.name=='.progress') or entry.path==scratch:
                        continue
                    if entry.is_dir(follow_symlinks=False):
                        stack.append(Path(entry.path))
                    else:
                        total += entry.stat(follow_symlinks=False).st_blocks*512
        return total

    def check(self, run=None, *, scratch=None, audit=False):
        try:
            used = self.usage(str(scratch) if scratch else None)
        except Exception:
            raise ValueError('QUOTA_CHECK_UNAVAILABLE') from None
        if used < self.limit or (used==self.limit and (run or audit)):
            return
        if run:
            # A leased job's UUID is immutable and is not yet published. Only
            # its own manifest may authorize cleanup, never an older snapshot.
            target = self.root / str(UUID(str(run)))
            manifest = target/'manifest.json'
            if (not target.is_symlink() and not manifest.is_symlink() and manifest.is_file()
                    and json.loads(manifest.read_text()).get('run_id')==target.name):
                shutil.rmtree(target)
        raise ValueError('STORAGE_QUOTA')


def pipeline(check):
    from app.services.studio_native_pipeline_worker_main import configuration, check_privileges, pg_connect, native_dispatcher
    options, root = configuration(os.environ)
    direct = os.getenv('C1_PIPELINE_DIRECT_SOURCES') == 'YES_LOCAL_ONLY'
    allowed = tuple(filter(None, os.getenv('C1_PIPELINE_ALLOWED_IPS','').split(',')))
    trusted = tuple(filter(None, os.getenv('C1_PIPELINE_TRUSTED_CERT_IPS','').split(',')))
    if not set(trusted).issubset(allowed) or (direct and not os.getenv('C1_STUDIO_CONNECTION_VAULT_KEY_FILE')):
        raise RuntimeError('Invalid sources')
    with pg_connect(**options) as conn:
        check_binding(conn)
        check_privileges(conn, direct_sources=direct)
    guard = StorageGuard(root, '/var/lib/coreanalytics/audit', lambda: pg_connect(**options))
    if check:
        guard.usage()
    else:
        dispatcher = native_dispatcher(guard.connect, root, direct_sources=direct,
                                       allowed_ips=allowed, trusted_cert_ips=trusted)
        if not hasattr(dispatcher,'storage_guard'):
            raise RuntimeError('Missing quota support')
        dispatcher.storage_guard = guard
        with guard.writer():
            dispatcher.once()


def validation(check):
    from historical_validation_main import configuration, check_privileges, HistoricalStore, process_one
    from core_pg_pool import connect
    options, root, audits = configuration(os.environ)
    with connect(**options) as conn:
        check_binding(conn)
        check_privileges(conn)
    if check:
        return
    guard = StorageGuard(root, audits.root, lambda: connect(**options))

    class LocalStore(HistoricalStore):
        def build_review(self, *args):
            review = super().build_review(*args)
            try:
                guard.check(audit=True)
            except Exception:
                # Called before commit_started. The staging context removes the audit.
                if review.get('materialized', True):
                    self.discard_review(review)
                raise
            return review

    store = LocalStore(guard.connect,root,audits)
    with guard.writer():
        store.ping()
        if not process_one(store):
            store.retire_one()


def health(check):
    import psycopg
    from dataset_health_worker import configuration, inspect_snapshot
    if os.getenv('STUDIO_DATASET_HEALTH')!='YES_LOCAL_ONLY':
        raise RuntimeError('Health disabled')
    options, root, audits = configuration(os.environ)
    options['application_name'] = 'dataset_health_local'
    with psycopg.connect(**options) as conn:
        check_binding(conn)
        if check:
            return
        job = conn.execute('SELECT ca_studio.dataset_health_claim()').fetchone()[0]
    if not job:
        return
    try:
        result = json.dumps(inspect_snapshot(root, audits, job))
    except Exception:
        result = None
    with psycopg.connect(**options) as conn:
        conn.execute('SELECT ca_studio.dataset_health_finish(%s::uuid,%s::jsonb)', (job['token'],result))


if __name__=='__main__':
    try:
        if os.getenv('STUDIO_PARQUET_STORAGE','local')!='local' or os.getenv('STUDIO_HISTORICAL_MODE')=='oss':
            raise RuntimeError('Local storage required')
        tasks = {'studio-worker':pipeline,'dataset-health-worker':health,'historical-validation-worker':validation}
        tasks[os.environ['CA_POOL_KIND']]('--check' in sys.argv)
        print('POOL_CHECK_OK' if '--check' in sys.argv else 'POOL_TURN_COMPLETE', flush=True)
    except Exception as exc:
        print('POOL_ERROR', type(exc).__name__, flush=True)
        sys.exit(1)
