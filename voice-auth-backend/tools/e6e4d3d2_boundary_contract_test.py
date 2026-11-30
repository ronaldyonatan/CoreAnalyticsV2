"""Pure offline E6-E4D3D2 test: intentionally no PostgreSQL writes."""
import os
from uuid import uuid4
from app.services.studio_connections_pg_writer_boundary import (
    TrustedActor, WriterNotProvisioned, write_connection,
)


def run():
    cid = uuid4()
    try:
        write_connection(actor={'user_id': str(uuid4())}, action='CREATE', connection_id=cid, payload={})
        raise AssertionError('untrusted actor unexpectedly accepted')
    except PermissionError:
        print('PASS: arbitrary actor dictionary rejected')
    try:
        write_connection(actor=TrustedActor(uuid4(), False), action='UPDATE', connection_id=cid, payload={})
        raise AssertionError('unverified actor unexpectedly accepted')
    except PermissionError:
        print('PASS: unverified actor rejected')
    os.environ['E6E4D3D2_WRITE_ENABLED'] = 'YES_LOCAL_ONLY'
    try:
        write_connection(actor=TrustedActor(uuid4(), True), action='REKEY', connection_id=cid, payload={'password': 'synthetic'})
        raise AssertionError('disabled executor unexpectedly performed write')
    except WriterNotProvisioned:
        print('PASS: even verified actor and opt-in environment cannot execute writes')
    finally:
        os.environ.pop('E6E4D3D2_WRITE_ENABLED', None)
    print('RESULT: E6-E4D3D2 DORMANT WRITER BOUNDARY PASS (NO DATABASE WRITES)')


if __name__ == '__main__':
    run()
