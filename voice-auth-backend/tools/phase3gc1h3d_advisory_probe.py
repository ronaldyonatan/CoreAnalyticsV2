"""C1-H3-D: safe PostgreSQL advisory transaction-lock probe.

No DB mutation. Does not enable C1 writes or change permissions.
Run from voice-auth-backend: PYTHONPATH=. python tools/phase3gc1h3d_advisory_probe.py
"""
import os
from pathlib import Path

import psycopg
from dotenv import load_dotenv

load_dotenv(dotenv_path=Path(__file__).resolve().parents[1] / '.env')

from app.services.management_pg_write_repository import c1_write_enabled

assert not c1_write_enabled(), 'STOP: C1 write gate enabled'
assert os.getenv('CORE_IDENTITY_PG_HOST') in {'127.0.0.1', 'localhost', '::1'}
assert os.getenv('CORE_IDENTITY_PG_PORT') == '5433'
assert os.getenv('CORE_IDENTITY_PG_DATABASE') == 'coreanalytics'
assert os.getenv('CORE_IDENTITY_PG_USER') == 'coreanalytics_app'

# Demonstration-only namespace. A production implementation must define a
# documented, stable key and use it in EVERY authorization writer.
NAMESPACE, ACTOR_KEY = 130013, 270027
params = dict(host=os.environ['CORE_IDENTITY_PG_HOST'], port=5433,
              dbname='coreanalytics', user='coreanalytics_app',
              password=os.environ['CORE_IDENTITY_PG_PASSWORD'], connect_timeout=5)

print('=== C1-H3-D ADVISORY LOCK PROBE (NO WRITES) ===')
with psycopg.connect(**params) as a, psycopg.connect(**params) as b:
    try:
        with a.cursor() as ac, b.cursor() as bc:
            ac.execute('SET TRANSACTION READ ONLY')
            bc.execute('SET TRANSACTION READ ONLY')
            ac.execute("SET LOCAL statement_timeout = '5000ms'")
            bc.execute("SET LOCAL statement_timeout = '5000ms'")
            ac.execute('SELECT pg_try_advisory_xact_lock(%s, %s)', (NAMESPACE, ACTOR_KEY))
            assert ac.fetchone()[0] is True, 'STOP: Connection A could not acquire lock'
            print('PASS: Transaction A acquired lock')
            bc.execute('SELECT pg_try_advisory_xact_lock(%s, %s)', (NAMESPACE, ACTOR_KEY))
            assert bc.fetchone()[0] is False, 'STOP: Transaction B unexpectedly acquired same lock'
            print('PASS: Transaction B blocked by same key')
            a.rollback()
            bc.execute('SELECT pg_try_advisory_xact_lock(%s, %s)', (NAMESPACE, ACTOR_KEY))
            assert bc.fetchone()[0] is True, 'STOP: Lock not released after rollback'
            print('PASS: Lock released on transaction A rollback')
    finally:
        a.rollback()
        b.rollback()
print('PASS: C1 write gate remains disabled')
print('RESULT: ADVISORY MECHANISM PASS; AUTHORIZATION CONCURRENCY NOT YET PROVEN')
