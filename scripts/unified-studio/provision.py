"""Single consumer for the durable signup queue on this Docker Desktop host."""
import argparse
import fcntl
import logging
from logging.handlers import RotatingFileHandler
import subprocess
import time
from uuid import UUID

import scheduler_setup
import threading
import worker_pool
import reader_pool
import admin_metrics
from local import ROOT, STATE, build, check_local, docker, sql

# One host holds the file lock for the entire worker lifetime. A 'building' row
# left by a previous process can be resumed immediately, using its original slot.
CLAIM = """
WITH job AS (
    SELECT i.slot FROM ca_saas.studio_instance i
      JOIN ca_saas.organization o ON o.id=i.tenant
      JOIN ca_saas.tenant_registry r ON r.org_id=o.id AND r.storage_mode='shared_schema'
     WHERE i.state IN ('queued','building','retry') AND i.next_attempt<=now()
     ORDER BY i.next_attempt,i.slot LIMIT 1 FOR UPDATE OF i SKIP LOCKED
)
UPDATE ca_saas.studio_instance i SET state='building',attempts=attempts+1
  FROM job WHERE i.slot=job.slot RETURNING i.slot,i.tenant,i.attempts
"""


def verify(slot, tenant):
    project = 'unified' + slot.hex
    containers = [project + '-' + name + '-1' for name in (
        'postgres-db', 'voice-auth', 'studio-worker', 'studio-scheduler', 'parquet-reader',
        'historical-validation-worker', 'dataset-health-worker', 'dataset-health-reader')]
    states = docker('inspect','--format','{{.State.Status}}',*containers).splitlines()
    if states != ['running'] * len(containers):
        raise RuntimeError('Services not running')
    # Pin before publishing. Check the instance through the same TLS connection
    # and non-superuser role used to sync the Studio directory.
    actual = docker('exec','-i',containers[1],'python','-',str(tenant),data=b"""
import os, sys, psycopg
with psycopg.connect(host='postgres-db',dbname='coreanalytics',user='studio_directory',
        password=os.environ['DIRECTORY_PASSWORD'],sslmode='verify-full',
        sslrootcert='/run/studio/pg-ca.crt',connect_timeout=5) as db:
    db.execute('INSERT INTO public.studio_binding(singleton,tenant) VALUES(1,%s) ON CONFLICT DO NOTHING',(sys.argv[1],))
    print(db.execute('SELECT tenant FROM public.studio_binding WHERE singleton=1').fetchone()[0])
""")
    if actual != str(tenant):
        raise RuntimeError('Binding mismatch')
    # Include the bridge DNS route and the credential mount in readiness.
    docker('exec','-i','coreanalyticsv2-voice-auth-1','python','-',slot.hex,data=b"""
import pathlib,socket,sys
slot=sys.argv[1]
if not (pathlib.Path('/run/tenant-services')/slot).read_text().strip():
    raise ValueError()
socket.create_connection(('studio-'+slot,5001),4).close()
""")


def process_one():
    job = sql(CLAIM)
    if not job:
        return False
    identity, owner, number = job.split('|')
    slot, tenant, attempt = UUID(identity), UUID(owner), int(number)
    guard = f"slot='{slot}' AND tenant='{tenant}' AND state='building' AND attempts={attempt}"
    logging.info('Starting %s attempt %s',slot,attempt)
    try:
        check_local()
        if docker('network','inspect','--format','{{.Internal}}','ca-local-studio-bridge') != 'true':
            raise RuntimeError('Missing bridge')
        build(slot)
        if sql(f"SELECT deployment FROM ca_saas.studio_instance WHERE {guard}")=='dedicated':
            verify(slot, tenant)
        if not sql(f"UPDATE ca_saas.studio_instance SET state='ready' WHERE {guard} RETURNING slot"):
            raise RuntimeError('Assignment changed')
    except (Exception, SystemExit) as exc:
        delay = min(300,10 * 2**min(attempt-1,5))
        # Never log command arguments, Docker metadata, database errors or credentials.
        step = exc.cmd[3] if isinstance(exc,subprocess.CalledProcessError) else 'check'
        logging.warning('Retry %s in %ds (%s, %s)',slot,delay,step,type(exc).__name__)
        sql(f"""UPDATE ca_saas.studio_instance SET state='retry',
               next_attempt=now()+interval '{delay} seconds' WHERE {guard}""")
    else:
        logging.info('Ready %s',slot)
    return True


def main(once):
    STATE.mkdir(exist_ok=True,parents=True)
    logging.basicConfig(level=logging.INFO,format='%(asctime)s %(message)s',handlers=[
        RotatingFileHandler(STATE/'provision.log',maxBytes=256*1024,backupCount=2)])
    with (STATE/'provision.lock').open('a') as lock:
        try:
            fcntl.flock(lock,fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            return
        connected = False
        next_sync = 0
        pool = None
        while True:
            try:
                if (ROOT/'.env.native-mode').read_text().strip() != 'STUDIO_COMPOSE_TARGET=1':
                    raise SystemExit('Local mode disabled')
                if not connected:
                    check_local()
                    connected = True
                    logging.info('Docker Desktop connected')
                    if not once and pool is None:
                        pool = threading.Thread(target=worker_pool.serve,daemon=True)
                        pool.start()
                        threading.Thread(target=reader_pool.serve,daemon=True).start()
                        threading.Thread(target=admin_metrics.serve,daemon=True).start()
                busy = process_one()
                if busy or time.monotonic() >= next_sync:
                    scheduler_setup.sync()
                    next_sync = time.monotonic() + 30
                if once:
                    return
                if not busy:
                    time.sleep(5)
            except (Exception,SystemExit) as exc:
                if once:
                    raise
                if connected:
                    logging.warning('Waiting for local Docker and database (%s)',type(exc).__name__)
                connected = False
                time.sleep(20)


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('--once',action='store_true')
    main(parser.parse_args().once)
