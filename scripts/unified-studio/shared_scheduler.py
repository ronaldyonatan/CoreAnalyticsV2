"""Local shared poller. The durable queues and dispatch locks live inside each Studio DB."""
from concurrent.futures import ThreadPoolExecutor, wait, FIRST_COMPLETED
from pathlib import Path
import json
import re
import signal
import threading
import time
from uuid import UUID

import psycopg

REGISTRY = Path('/run/scheduler/active.json')
INTERVAL = 8
LIMIT = 4
BATCH = 10


def connect(slot, password):
    return psycopg.connect(
        host='postgres-db', dbname='studio_'+slot, user='scheduler_'+slot, password=password,
        sslmode='verify-full', sslrootcert='/run/studio/pg-ca.crt', connect_timeout=4,
        application_name='studio-shared-scheduler', autocommit=True,
        options='-c statement_timeout=5000 -c lock_timeout=1500')


def poll(slot, profile, check=False):
    if not re.fullmatch('[0-9a-f]{32}', slot):
        raise ValueError('Invalid slot')
    tenant = UUID(profile['tenant'])
    with connect(slot, profile['password']) as db:
        # Each call commits a single dispatch, including the job and next fire time.
        for _ in range(BATCH):
            result, = db.execute('SELECT public.studio_poll(%s,%s)',(tenant,check)).fetchone()
            if check:
                if result != 'READY':
                    raise RuntimeError('Invalid binding')
                return
            if result == 'IDLE':
                break
            if result not in ('QUEUED','ACCESS_REVOKED','INVALID_SCHEDULE','SKIPPED_BUSY'):
                raise RuntimeError('Unexpected dispatch result')
            print('SHARED_SCHEDULER_'+result, flush=True)
        # Hints carry only worker classes. Leases and real claims remain native.
        kinds, = db.execute('SELECT public.studio_work(%s)',(tenant,)).fetchone()
        hint = Path('/tmp/work-'+slot)
        tmp = Path('/tmp/pending-'+slot)
        tmp.write_text(json.dumps(kinds))
        tmp.replace(hint)
        return result != 'IDLE'


def serve(stop):
    # Earliest eligible slot first. Never submit more than one batch per slot.
    due, failures, running = {}, {}, {}
    with ThreadPoolExecutor(max_workers=LIMIT) as pool:
        while not stop.is_set():
            for job in list(running):
                if not job.done():
                    continue
                slot = running.pop(job)
                try:
                    backlog = job.result()
                    Path('/tmp/ok-'+slot).touch()
                    failures.pop(slot, None)
                    due[slot] = time.monotonic() + (0.25 if backlog else INTERVAL)
                except Exception:
                    count = min(failures.get(slot, 0)+1, 5)
                    failures[slot] = count
                    due[slot] = time.monotonic() + min(120, 5*2**(count-1))
                    print('SHARED_SCHEDULER_RETRY', slot[:8], flush=True)
            profiles = json.loads(REGISTRY.read_text())
            for slot in due.keys()-profiles.keys():
                del due[slot]
                failures.pop(slot, None)
            for slot in sorted(profiles, key=lambda s: due.get(s, 0)):
                if len(running) >= LIMIT or due.get(slot, 0) > time.monotonic():
                    break
                if slot not in running.values():
                    running[pool.submit(poll, slot, profiles[slot])] = slot
            Path('/tmp/scheduler-live').touch()
            if running:
                wait(running, timeout=1, return_when=FIRST_COMPLETED)
            else:
                stop.wait(1)


if __name__ == '__main__':
    stopped = threading.Event()
    signal.signal(signal.SIGTERM, lambda *_: stopped.set())
    signal.signal(signal.SIGINT, lambda *_: stopped.set())
    serve(stopped)
