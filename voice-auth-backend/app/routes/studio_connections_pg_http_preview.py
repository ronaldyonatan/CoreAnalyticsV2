"""E6-E4D1 isolated HTTP read preview. NOT registered in server.py.

Only explicit local-test registration in an isolated Flask process is permitted.
No writes, no credential retrieval, no fallback to BEAM.
"""
from __future__ import annotations
import os
import uuid
from flask import Blueprint, jsonify
from app.routes.studio_connections_api import _principal
from app.services.studio_connections_pg_read import (
    ConnectionPreviewError, list_connections_preview,
)

studio_connections_pg_preview_bp = Blueprint(
    'studio_connections_pg_preview', __name__,
    url_prefix='/api/studio/connections-pg-preview',
)


def _enabled():
    return (
        os.environ.get('E6E4D1_HTTP_PREVIEW_ENABLED') == 'YES_LOCAL_ONLY'
        and os.environ.get('STUDIO_CONNECTIONS_PG_PREVIEW_ENABLED') == 'YES_LOCAL_ONLY'
        and os.environ.get('CORE_IDENTITY_PG_DATABASE') == 'coreanalytics_c1_test'
        and os.environ.get('CORE_IDENTITY_PG_HOST') in ('localhost', '127.0.0.1', '::1')
        and os.environ.get('CORE_IDENTITY_PG_PORT') == '5433'
        and os.environ.get('CORE_IDENTITY_PG_USER') == 'coreanalytics_app'
    )


@studio_connections_pg_preview_bp.get('')
def list_preview_http():
    response = None
    try:
        # Enforce safety gate before session/profile calls or DB connections.
        if not _enabled():
            response = jsonify(success=False, code='PG_HTTP_PREVIEW_DISABLED')
            response.status_code = 503
        else:
            actor = _principal()  # server-validated cookie session and data_studio permission
            snapshot = os.environ.get('E6E4D1_SNAPSHOT_ID', '')
            try:
                snapshot = str(uuid.UUID(snapshot))
            except (TypeError, ValueError, AttributeError):
                raise ConnectionPreviewError('PG_HTTP_PREVIEW_SNAPSHOT_INVALID', 503) from None
            # Actor is NEVER accepted from query string, JSON or headers.
            rows = list_connections_preview(actor, snapshot)
            response = jsonify(success=True, data=rows)
    except PermissionError as exc:
        code = str(exc)
        response = jsonify(success=False, code=code)
        response.status_code = 401 if code == 'AUTH_REQUIRED' else 403
    except ConnectionPreviewError as exc:
        response = jsonify(success=False, code=str(exc))
        response.status_code = exc.status
    except Exception:
        response = jsonify(success=False, code='PG_HTTP_PREVIEW_UNAVAILABLE')
        response.status_code = 503
    response.headers['Cache-Control'] = 'no-store'
    return response
