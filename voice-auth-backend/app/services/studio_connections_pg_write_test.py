"""E6-E4B test-only, NOT connected to Flask. BEAM remains default.

Important: actor UUID is NOT session-authenticated here. NEVER wire this
interface into HTTP until trusted identity binding and grants are redesigned.
"""
from __future__ import annotations
import os
import uuid
from app.services.studio_connection_vault_pg import seal


class WritePreviewError(RuntimeError):
    pass


def _id(value):
    try:
        return str(uuid.UUID(str(value)))
    except (TypeError, ValueError, AttributeError):
        raise WritePreviewError('INVALID_UUID') from None


def _connection():
    if (os.getenv('E6E4B_WRITE_TEST_ONLY') != 'YES_LOCAL_ONLY' or
        os.getenv('CORE_IDENTITY_PG_DATABASE') != 'coreanalytics_c1_test' or
        os.getenv('CORE_IDENTITY_PG_HOST') not in ('127.0.0.1','localhost','::1') or
        os.getenv('CORE_IDENTITY_PG_PORT') != '5433' or
        os.getenv('CORE_IDENTITY_PG_USER') != 'coreanalytics_app' or
        not os.getenv('CORE_IDENTITY_PG_PASSWORD')):
        raise WritePreviewError('TEST_ONLY_WRITE_DISABLED')
    from psycopg import connect
    return connect(host=os.environ['CORE_IDENTITY_PG_HOST'], port=5433,
                   dbname='coreanalytics_c1_test', user='coreanalytics_app',
                   password=os.environ['CORE_IDENTITY_PG_PASSWORD'],
                   connect_timeout=5, options='-c statement_timeout=5000 -c lock_timeout=2000')


_SQL = '''SELECT ca_studio.e6e4b_write_test(
    %s::uuid,%s::text,%s::uuid,%s::text,%s::text,%s::text,%s::integer,
    %s::text,%s::text,%s::text,%s::smallint,%s::bytea,%s::bytea)'''


def write_test(actor_id, action, connection_id, *, name=None, kind=None,
               host=None, port=None, database=None, auth=None, login=None,
               secret=None):
    """Returns only 'OK'. Secrets never logged or returned.

    All SQL operations, including ownership, metadata, sealed vault and audit,
    occur inside ONE PostgreSQL function transaction.
    """
    actor, conn_id = _id(actor_id), _id(connection_id)
    action = str(action).upper()
    if action not in ('CREATE','UPDATE','DEACTIVATE','REKEY'):
        raise WritePreviewError('INVALID_ACTION')
    if action in ('CREATE','REKEY'):
        if secret is None:
            raise WritePreviewError('SECRET_REQUIRED')
        # E6-E4A enforces key and test-only gate; encryption is server-side Python.
        envelope = seal(conn_id, secret)
    else:
        if secret is not None:
            raise WritePreviewError('SECRET_NOT_ALLOWED_FOR_ACTION')
        envelope = {}
    with _connection() as conn:
        with conn.cursor() as cur:
            cur.execute(_SQL, (actor, action, conn_id, name, kind, host,
                     port, database, auth, login, envelope.get('key_version'),
                     envelope.get('nonce'), envelope.get('ciphertext')))
            return cur.fetchone()[0]
