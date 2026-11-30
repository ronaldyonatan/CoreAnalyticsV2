"""Offline fail-closed test and optional live read test (no database changes)."""
import os
import uuid
from app.services.studio_connections_pg_read import (
    ConnectionPreviewError, list_connections_preview, mutate_connection_preview
)

ACTOR = '00000000-0000-0000-0000-000000000001'
SNAPSHOT = 'a31ffcd2-f27d-4b71-9c1d-e982c26aaced'

def deny(call, expected):
    try:
        call()
    except ConnectionPreviewError as exc:
        assert str(exc) == expected, (str(exc), expected)
    else:
        raise AssertionError('Expected denial: ' + expected)

os.environ.pop('STUDIO_CONNECTIONS_PG_PREVIEW_ENABLED', None)
deny(lambda: list_connections_preview(ACTOR, SNAPSHOT), 'PG_CONNECTIONS_PREVIEW_DISABLED')
deny(lambda: mutate_connection_preview(), 'PG_CONNECTIONS_WRITE_DISABLED')
deny(lambda: list_connections_preview('not-a-uuid', SNAPSHOT), 'INVALID_UUID')
print('PASS: E6-E2 opt-in gate, invalid ID, write-denial')

if os.getenv('E6E2_RUN_LIVE') == 'YES_LOCAL_ONLY':
    os.environ['STUDIO_CONNECTIONS_PG_PREVIEW_ENABLED'] = 'YES_LOCAL_ONLY'
    # A nonexistent identity cannot list any connections. The DB itself must be reachable.
    deny(lambda: list_connections_preview(ACTOR, SNAPSHOT), 'OBJECT_ACCESS_ACTOR_INACTIVE')
    print('PASS: PostgreSQL live inactive/unknown actor denied')
print('RESULT: E6-E2 READ PREVIEW CONTRACT PASS')
