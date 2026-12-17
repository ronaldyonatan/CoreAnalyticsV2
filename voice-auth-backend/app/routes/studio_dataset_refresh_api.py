"""Dataset-scoped source refresh settings. Scheduling is independent."""
import hashlib
import hmac
import json
import os
import time
import uuid

from flask import Blueprint, request
from app.routes.c1_studio_native_connections_api import _principal
from app.routes.c1_studio_native_preview_api import _key, _respond
from app.routes.studio_connections_api import _mutating
from app.services.identity_pg_connection import identity_connect

dataset_refresh_bp = Blueprint('dataset_refresh', __name__, url_prefix='/api/studio/native-connections')


def refresh_enabled():
    return ((os.getenv('STUDIO_PARQUET_STORAGE'), os.getenv('STUDIO_DATASET_REFRESH'))
            in (('local', 'YES_LOCAL_ONLY'), ('oss', 'oss'))
            and os.getenv('C1_STUDIO_NATIVE_CONNECTIONS_ENABLED') == 'YES_LOCAL_ONLY')


def refresh_control(actor, dataset_id, settings=None):
    actor, dataset_id = uuid.UUID(str(actor)), uuid.UUID(str(dataset_id))
    command = {'action': 'view'} if settings is None else {**settings, 'action': 'save'}
    payload = json.dumps(command, ensure_ascii=False, separators=(',', ':'), allow_nan=False)
    epoch, nonce = int(time.time()), uuid.uuid4()
    message = f'dataset-refresh-v1|{actor}|DATASET|{dataset_id}|{epoch}|{nonce}|{payload}'
    signature = hmac.new(_key(), message.encode(), hashlib.sha256).hexdigest()
    with identity_connect(application_name='dataset_refresh_settings') as conn:
        if settings is not None:
            conn.execute('SET TRANSACTION READ WRITE')
        return conn.execute(
            'SELECT ca_studio.dataset_refresh_control(%s::uuid,%s::uuid,%s::bigint,%s::uuid,%s,%s)',
            (actor, dataset_id, epoch, nonce, payload, signature)).fetchone()[0]


def valid(settings):
    if not isinstance(settings, dict) or type(settings.get('revision')) is not int or settings['revision'] < 0:
        return False
    if settings.get('mode') == 'FULL':
        return set(settings) == {'mode', 'revision'}
    return (settings.get('mode') == 'INCREMENTAL'
            and set(settings) == {'mode', 'revision', 'days', 'date_column', 'keys'}
            and type(settings['days']) is int and 1 <= settings['days'] <= 366
            and isinstance(settings['date_column'], str) and 1 <= len(settings['date_column']) <= 128
            and isinstance(settings['keys'], list) and 1 <= len(settings['keys']) <= 8
            and all(isinstance(k, str) and 1 <= len(k) <= 128 for k in settings['keys'])
            and len(set(settings['keys'])) == len(settings['keys']))


@dataset_refresh_bp.route('/stored-datasets/<uuid:dataset_id>/refresh-settings', methods=['GET', 'POST'])
def settings(dataset_id):
    if not refresh_enabled():
        return _respond({'success': False, 'code': 'REFRESH_DISABLED'}, 404)
    try:
        actor = _principal()
        body = None
        if request.method == 'POST':
            _mutating()
            request.max_content_length = 16384
            body = request.get_json(silent=True)
            if not valid(body):
                return _respond({'success': False, 'code': 'REFRESH_INVALID'}, 400)
        result = refresh_control(actor, dataset_id, body)
        if result.get('success') is True:
            return _respond(result)
        if result.get('code') in ('REFRESH_STALE', 'REFRESH_BUSY', 'REFRESH_UNSUPPORTED', 'REFRESH_INVALID'):
            return _respond(result, 409)
    except PermissionError:
        pass
    except Exception:
        return _respond({'success': False, 'code': 'REFRESH_UNAVAILABLE'}, 503)
    return _respond({'success': False, 'code': 'REFRESH_ACCESS_DENIED'}, 403)
