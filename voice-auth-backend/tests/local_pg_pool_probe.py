"""Only invoked in disposable containers from scripts/test-local-pg-pool.py."""
from concurrent.futures import ThreadPoolExecutor
import logging
import os
import threading
import time

import psycopg
from psycopg.rows import dict_row
from psycopg_pool import PoolTimeout, TooManyRequests

service = os.environ['CORE_PG_POOL_SERVICE']
if service == 'historical-validation-worker':
    import core_pg_pool as adapter
else:
    from app.services import core_pg_pool as adapter

worker = service in ('studio-worker', 'studio-scheduler', 'historical-validation-worker')
role = 'coreanalytics_pipeline_worker' if worker else 'coreanalytics_app'
params = dict(host='postgres-db', port=5432, dbname='coreanalytics', user=role,
              password=os.environ['PGPASSWORD'], connect_timeout=5)
if os.getenv('CORE_PG_POOL_PROFILE') == 'production':
    prefix = 'C1_PIPELINE_WORKER' if worker else 'CORE_IDENTITY_PG'
    os.environ.update({prefix+'_HOST':'postgres-db',prefix+'_PORT':'5432',prefix+'_SSLROOTCERT':'/tmp/ca.crt'})
    params.update(sslmode='verify-full', sslrootcert='/tmp/ca.crt', gssencmode='disable')
limit = adapter.LIMITS[service]
logging.disable(logging.WARNING)


def borrow(**options):
    return adapter.connect(**params, **options)


def until(condition, timeout=6):
    deadline = time.monotonic() + timeout
    while not condition():
        if time.monotonic() > deadline:
            raise AssertionError(adapter._pool.get_stats())
        time.sleep(.02)


def idle():
    stats = adapter._pool.get_stats()
    return stats['pool_available'] == stats['pool_size']


def test_session():
    with borrow() as conn:
        pid = conn.info.backend_pid
        if 'sslmode' in params:
            assert conn.execute('SELECT ssl FROM pg_stat_ssl WHERE pid=pg_backend_pid()').fetchone() == (True,)
        assert conn.execute('SELECT current_user').fetchone() == (role,)
        if worker:
            assert conn.execute('SHOW idle_session_timeout').fetchone() == ('10min',)
            assert conn.execute('SHOW idle_in_transaction_session_timeout').fetchone() == ('5min',)
        conn.execute('CREATE TEMP TABLE temp_probe(i int)')
        conn.execute('SET search_path TO pg_catalog')
        conn.execute('SELECT pg_advisory_lock(%s)', (pid,))
    until(idle)
    with borrow(row_factory=dict_row, application_name='probe',
                options='-c statement_timeout=10000 -c default_transaction_read_only=on') as conn:
        assert conn.info.backend_pid == pid
        assert conn.execute('SHOW transaction_read_only').fetchone()['transaction_read_only'] == 'on'
        assert conn.execute('SHOW application_name').fetchone()['application_name'] == 'probe'
        assert conn.execute("SELECT to_regclass('pg_temp.temp_probe') AS x").fetchone()['x'] is None
        assert not conn.execute("SELECT 1 FROM pg_locks WHERE locktype='advisory' AND pid=pg_backend_pid()").fetchone()
    until(idle)
    with borrow(options='-c default_transaction_read_only=on') as conn:
        conn.execute('SET TRANSACTION READ WRITE')
        assert conn.execute('SHOW transaction_read_only').fetchone() == ('off',)
        assert conn.execute('SHOW application_name').fetchone() == ('ca_pool:' + service,)
        assert conn.execute('SHOW statement_timeout').fetchone() == ('0',)
        if service == 'voice-auth':
            conn.execute('INSERT INTO pool_probe VALUES (1)')
    until(idle)
    try:
        with borrow() as conn:
            if service == 'voice-auth':
                conn.execute('INSERT INTO pool_probe VALUES (2)')
            conn.execute('SELECT 1/0')
    except psycopg.errors.DivisionByZero:
        pass
    else:
        raise AssertionError('SQL error was lost')
    until(idle)
    with psycopg.connect(**params, autocommit=True) as control:
        assert control.execute("SELECT pg_terminate_backend(%s, 2000)", (pid,)).fetchone()[0]
    with borrow() as conn:
        assert conn.info.backend_pid != pid
        assert conn.execute('SELECT 1').fetchone() == (1,)
    until(idle)
    try:
        with adapter.connect(**{**params, 'password': 'different'}):
            raise AssertionError('Reused another profile')
    except RuntimeError as exc:
        assert str(exc) == 'PG_POOL_PROFILE_CHANGED'


def stress():
    release = threading.Event()
    full = threading.Barrier(limit + 1)
    def request(first=False):
        with borrow() as conn:
            if first:
                full.wait(8)
            # Test clients stand in for overlapping requests. No open transaction
            # while waiting for the other services to reach their high-water mark.
            if not release.wait(50):
                raise TimeoutError('Parent disappeared')
            return conn.execute('SELECT pg_backend_pid()').fetchone()[0]

    with ThreadPoolExecutor(max_workers=limit + 20) as executor:
        jobs = [executor.submit(request, True) for _ in range(limit)]
        try:
            # During cold start the library also counts requests waiting for a
            # new socket. Fill every slot before saturating the waiting queue.
            full.wait(8)
            jobs.extend(executor.submit(request) for _ in range(20))
            until(lambda: adapter._pool.get_stats()['requests_waiting'] == 20
                  and adapter._pool.get_stats()['pool_size'] == limit, timeout=9)
            try:
                with borrow():
                    raise AssertionError('Queue limit bypassed')
            except TooManyRequests:
                pass
            print('READY', service, 'limit', limit, 'queued 20, excess rejected', flush=True)
            assert input() == 'release'
        finally:
            release.set()
        pids = {job.result() for job in jobs}
        assert len(pids) == limit, (service, len(pids))
    until(idle)
    if service == 'studio-worker':
        from contextlib import ExitStack
        with ExitStack() as stack:
            for _ in range(limit):
                stack.enter_context(borrow())
            start = time.monotonic()
            try:
                with borrow():
                    raise AssertionError('Unexpected checkout')
            except PoolTimeout:
                assert 9.8 <= time.monotonic()-start < 12
        with borrow() as conn:
            assert conn.execute('SELECT 1').fetchone() == (1,)
        print('PASS 10s bounded timeout and recovery')
    print('PASS', service, len(jobs), 'requests, reuse, session cleanup, replacement after disconnect')


test_session()
stress()
adapter.close_pool()
