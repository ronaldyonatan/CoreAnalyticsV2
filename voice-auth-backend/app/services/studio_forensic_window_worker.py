"""Lease-bound SQL Server window refresh. Only complete artifacts enter the catalog."""
from contextlib import contextmanager
from datetime import date, datetime
import json
import logging
import os
from pathlib import Path
import shutil
import subprocess
import tempfile
import threading
import time
import uuid

import duckdb
from psycopg.types.json import Jsonb

from app.services.studio_historical_window_query import bounded_sqlserver_query
from historical_window_artifact import build_window_artifact
from historical_window_schedule import daily_window, weekly_cycle
from parquet_reader import build_output_index

log = logging.getLogger(__name__)


def fetch_chunk(dispatcher, request, scratch):
    """Use the normal guarded JDBC driver with a private root and a fresh ID."""
    from app.services.studio_dispatcher import driver_launch, terminate
    command, env = driver_launch(os.environ)
    dispatcher.prepare_driver_environment(env, request)
    env['STUDIO_BATCH_STORAGE_ROOT'] = str(scratch)
    # Raw periods are private inputs. Only the complete merged run belongs in OSS.
    env['STUDIO_PARQUET_STORAGE'] = 'local'
    payload = json.dumps(request, allow_nan=False).encode() + b'\n'
    if len(payload) > 1024 * 1024:
        raise ValueError('BATCH_REQUEST_TOO_LARGE')
    with subprocess.Popen(command, stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                          stderr=subprocess.DEVNULL, env=env, cwd='/tmp', start_new_session=True) as proc:
        try:
            output, _ = proc.communicate(payload, timeout=dispatcher.timeout)
        except BaseException:
            terminate(proc)
            raise
        if proc.returncode or len(output)>3*1024*1024 or json.loads(output).get('success') is not True:
            raise ValueError('WINDOW_READ_FAILED')


def verify_period(files, column, period):
    """Validate each source response before counting its period as complete."""
    quoted = '"' + column.replace('"', '""') + '"'
    bounds = [date.fromisoformat(period[k]) for k in ('start','end_exclusive')]
    with duckdb.connect(':memory:', config={'threads': 1, 'memory_limit': '256MB'}) as db:
        db.execute("SET TimeZone='Asia/Jakarta'")
        db.from_parquet([str(path) for path in files]).create_view('chunk')
        if db.execute(f'''SELECT 1 FROM chunk WHERE {quoted} IS NULL
                       OR CAST({quoted} AS DATE) < ? OR CAST({quoted} AS DATE) >= ? LIMIT 1''', bounds).fetchone():
            raise ValueError('WINDOW_OUT_OF_RANGE')


def assemble(root, scratch, plan, request, fetch, progress, check):
    """Freeze all chunks, then merge once against the same immutable baseline."""
    run = str(uuid.UUID(request['run_id']))
    source, = request['sources']
    output, = request['outputs']
    if (source['kind'] != 'sqlserver_query' or source.get('identity_mode') != 'connection'
            or request['nodes'] or output['id'] != 'output' or 'destination' in output):
        raise ValueError('WINDOW_UNSUPPORTED')
    def pinned(pin):
        identity = str(uuid.UUID(pin['run_id']))
        schema, _, count = build_output_index(str(root), identity, 'output')
        if (pin['output_node_id'] != 'output' or count != pin['row_count']
                or schema != json.loads(pin['schema_json'])):
            raise ValueError('WINDOW_BASELINE_CHANGED')
        return root/identity/'output-0', schema, count

    active, schema, count = pinned(plan['baseline'])
    base = active
    if plan.get('pending_input'):
        base, proposed_schema, count = pinned(plan['pending_input'])
        if proposed_schema != schema or base == active:
            raise ValueError('WINDOW_BASELINE_CHANGED')
    instant = datetime.fromisoformat(plan['scheduled_for'])
    windows = {'daily': lambda: [daily_window(instant, plan.get('days', 3))],
               'weekly': lambda: weekly_cycle(instant)['windows']}[plan['kind']]()
    if len(windows) != plan['total']:
        raise ValueError('WINDOW_RUN_INVALID')
    combined = scratch / 'chunks'
    combined.mkdir(mode=0o700)
    rows = 0
    for index, period in enumerate(windows, 1):
        check()
        query = bounded_sqlserver_query(source['query'], plan['date_column'], period['start'], period['end_exclusive'])
        chunk_id = str(uuid.uuid4())
        fetch({**request, 'run_id': chunk_id, 'sources': [{**source, 'query': query}]}, scratch)
        actual, _, size = build_output_index(str(scratch), chunk_id, 'output')
        if actual != schema:
            raise ValueError('WINDOW_SCHEMA_MISMATCH')
        part_dir = scratch / chunk_id / 'output-0'
        files = list(part_dir.glob('part-*.parquet'))
        verify_period(files, plan['date_column'], period)
        for file in files:
            file.rename(combined / f'part-{index:02}-{file.name}')
        check()
        progress(index, size)
        rows += size
    (combined / '_SUCCESS').touch(mode=0o600)
    result = build_window_artifact(base, combined, scratch, schema,
        run_id=run, name=output['name'], keys=plan['keys'], date_column=plan['date_column'],
        start=windows[0]['start'], end_exclusive=windows[-1]['end_exclusive'], source_complete=True,
        review_before=plan.get('review_before'), review_baseline=active if base != active else None)
    if result['rows'] != count-result['prior_rows']+rows or result['window_rows'] != rows:
        raise ValueError('WINDOW_ROW_COUNT_MISMATCH')
    check()
    # Only the verified, full snapshot can appear at root/run. Never overwrite
    # another attempt. Readers cannot resolve it until the SQL transaction commits.
    final = root / run
    final.mkdir(mode=0o700)
    try:
        (scratch/run/'output-0').rename(final/'output-0')
        (scratch/run/'manifest.json').rename(final/'manifest.json')
        for folder in (final, root):
            fd = os.open(folder, os.O_RDONLY | os.O_DIRECTORY)
            try:
                os.fsync(fd)
            finally:
                os.close(fd)
        if build_output_index(str(root), run, 'output')[2] != result['rows']:
            raise ValueError('WINDOW_ROW_COUNT_MISMATCH')
    except BaseException:
        shutil.rmtree(final)
        raise
    receipt = {k:result[k] for k in ('prior_rows','missing','window_rows')}
    if base != active:
        receipt['review_missing'] = result['review_missing']
    return receipt


def materialize(storage, target, run):
    manifest = storage.manifest(run)
    if not manifest or len(manifest['outputs']) != 1 or manifest['outputs'][0].get('id') != 'output':
        raise ValueError('WINDOW_BASELINE_CHANGED')
    storage.download_output(manifest, manifest['outputs'][0], target/run/'output-0')
    (target/run/'manifest.json').write_text(json.dumps(manifest, ensure_ascii=False), encoding='utf8')
    return manifest


def assemble_oss(storage, scratch, plan, request, fetch, progress, check, *, candidate=False, pending_digest=None):
    # Pin every input to its PostgreSQL run ID. Never reuse files from a prior attempt.
    root = scratch / 'snapshots'
    root.mkdir(mode=0o700)
    check()
    materialize(storage, root, str(uuid.UUID(plan['baseline']['run_id'])))
    if plan.get('pending_input'):
        check()
        source = storage.candidates(pending_digest) if pending_digest else storage
        materialize(source, root, str(uuid.UUID(plan['pending_input']['run_id'])))
    receipt = assemble(root, scratch, plan, request, fetch, progress, check)
    run = str(uuid.UUID(request['run_id']))
    manifest = json.loads((root/run/'manifest.json').read_text())
    check()
    destination = storage.candidates() if candidate else storage
    destination.publish(root/run, manifest)
    check()
    remote = materialize(destination, scratch / 'verify', run)
    schema, _, count = build_output_index(str(scratch/'verify'), run, 'output')
    output = manifest['outputs'][0]
    if (schema != output['schema'] or count != output['row_count']
            or remote['outputs'][0].get('name') != output['name']):
        raise ValueError('WINDOW_ROW_COUNT_MISMATCH')
    return receipt


class WindowIngest:
    def __init__(self, dispatcher):
        self.dispatcher = dispatcher
        self.store = dispatcher.store
        self.worker = dispatcher.worker_id
        self.next_tick = 0

    def tick(self):
        if os.getenv('STUDIO_FORENSIC_WINDOWS') not in ('YES_LOCAL_ONLY', 'oss'):
            return
        if time.monotonic() < self.next_tick:
            return
        self.next_tick = time.monotonic()+10
        try:
            self.store._execute('SELECT ca_studio.forensic_tick()', ())
        except Exception:
            log.error('FORENSIC_TICK_FAILED')

    @contextmanager
    def renew(self, run):
        stop = threading.Event()
        lost = threading.Event()

        def heartbeat():
            while not stop.wait(self.dispatcher.heartbeat_seconds):
                try:
                    if self.store.heartbeat(self.worker, run)['cancel_requested']:
                        lost.set()
                        return
                except Exception:
                    lost.set()
                    return

        def check():
            if lost.is_set() or self.dispatcher.stopping:
                raise ValueError('WINDOW_LEASE_LOST')

        thread = threading.Thread(target=heartbeat, daemon=True)
        thread.start()
        try:
            yield check
        finally:
            stop.set()
            thread.join()

    def process(self, request, graph, job, *, candidate=None):
        from app.services.studio_dispatcher import committed_outputs
        if not any(x.get('kind') in ('sqlserver_query','sqlserver','postgresql') for x in request['sources']):
            return False
        run = request['run_id']
        claim = self.store._lease(self.worker, run)

        def step(operation, index=0, rows=0, manifest=None):
            return self.store._execute(
                'SELECT ca_studio.forensic_window_step(%s::uuid,%s::uuid,%s::bigint,%s,%s,%s::bigint,%s::jsonb)',
                (*claim, operation, index, rows, Jsonb(manifest) if manifest else None))[0]

        plan = step('plan')
        if plan is None:
            return False
        def authorize():
            self.dispatcher.authorize_pipeline(job['requested_by'], job['pipeline_id'], run, self.worker)

        def fetch(chunk, path):
            authorize()
            fetch_chunk(self.dispatcher, chunk, path)

        root = Path(self.dispatcher.root).resolve()
        with self.renew(run) as check, tempfile.TemporaryDirectory(prefix='.forensic-'+run+'-',dir=root) as temp:
            args = (Path(temp), plan, request, fetch, lambda i, n: step('chunk', i, n), check)
            if os.getenv('STUDIO_PARQUET_STORAGE') == 'oss':
                from oss_parquet_storage import configured_storage, candidates_enabled
                if candidates_enabled() and bool(candidate) != (plan.get('review_before') is not None):
                    raise ValueError('WINDOW_BASELINE_CHANGED')
                pending_digest = None
                if candidate and plan.get('pending_input'):
                    pending_digest = self.store._execute('SELECT ca_studio.oss_candidate_digest(%s::uuid)',
                        (plan['pending_input']['run_id'],))[0]
                receipt = assemble_oss(configured_storage(), *args, candidate=bool(candidate), pending_digest=pending_digest)
            else:
                receipt = assemble(root, *args)
            outputs = committed_outputs(root,run,graph,candidate=candidate)
            if not outputs:
                raise ValueError('BATCH_MANIFEST_MISSING')
            check()
            authorize()
            if getattr(self.dispatcher,'storage_guard',None):
                self.dispatcher.storage_guard.check(run, scratch=Path(temp))
            step('publish', plan['total'], receipt['window_rows'], {'outputs':outputs,'window':receipt})
        return True
