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


def health_enabled():
    return (refresh_enabled() and (os.getenv('STUDIO_PARQUET_STORAGE'), os.getenv('STUDIO_DATASET_HEALTH'))
            in (('local','YES_LOCAL_ONLY'), ('oss','oss')))


def health_control(actor, command):
    actor = uuid.UUID(str(actor))
    payload = json.dumps(command, ensure_ascii=False, separators=(',', ':'), allow_nan=False)
    epoch, nonce = int(time.time()), uuid.uuid4()
    message = f'dataset-health-v1|{actor}|{epoch}|{nonce}|{payload}'
    signature = hmac.new(_key(), message.encode(), hashlib.sha256).hexdigest()
    with identity_connect(application_name='dataset_health_local') as conn:
        if command['action'] == 'save':
            conn.execute('SET TRANSACTION READ WRITE')
        return conn.execute(
            'SELECT ca_studio.dataset_health_control(%s::uuid,%s::bigint,%s::uuid,%s,%s)',
            (actor, epoch, nonce, payload, signature)).fetchone()[0]


def valid_health(body):
    if not isinstance(body, dict) or set(body) != {'id','target','keys','date_column','max_days'}:
        return False
    try:
        uuid.UUID(str(body['id']))
    except ValueError:
        return False
    keys, date, limit = body['keys'], body['date_column'], body['max_days']
    return (isinstance(body['target'], dict) and isinstance(keys, list) and len(keys) <= 8
            and all(isinstance(k, str) and 1 <= len(k) <= 128 for k in keys)
            and len(set(keys)) == len(keys)
            and (date is None or isinstance(date, str) and 1 <= len(date) <= 128)
            and (limit is None or date is not None and type(limit) is int and 0 <= limit <= 3650))


@dataset_refresh_bp.route('/dataset-health', methods=['GET','POST'])
def dataset_health():
    if not health_enabled():
        return _respond({'success':False,'code':'HEALTH_DISABLED'}, 404)
    try:
        actor = _principal()
        command = {'action':'list'}
        if request.method == 'POST':
            _mutating()
            request.max_content_length = 16384
            body = request.get_json(silent=True)
            if not valid_health(body):
                return _respond({'success':False,'code':'HEALTH_INVALID'}, 400)
            command = {**body, 'action':'save'}
        result = health_control(actor, command)
        if result.get('success') is True:
            return _respond(result)
        if result.get('code') in ('HEALTH_STALE','HEALTH_INVALID'):
            return _respond(result, 409)
    except PermissionError:
        pass
    except Exception:
        return _respond({'success':False,'code':'HEALTH_UNAVAILABLE'}, 503)
    return _respond({'success':False,'code':'HEALTH_ACCESS_DENIED'}, 403)


def _duplicate_page(snapshot, scan, group, page, field_page):
    """Only the server can select the artifact and the grouping columns."""
    import re
    from pathlib import Path
    import requests

    from app.services.dataset_analyze import analysis_reader
    if not health_enabled() or os.getenv('STUDIO_PARQUET_ALLOW_HTTP', '').lower() != 'true':
        raise PermissionError()
    token = Path(os.environ['STUDIO_PARQUET_READER_TOKEN_FILE']).read_text().strip()
    if not re.fullmatch(r'[A-Za-z0-9]{32,256}', token):
        raise PermissionError()
    keys = scan['target']['keys']
    body = dict(run_id=snapshot['run_id'], node_id=snapshot['output_node_id'],
                version=snapshot['output_version_id'], row_count=snapshot['row_count'],
                keys=keys, groups=scan['result']['groups'], group=group, page=page, field_page=field_page)
    with requests.Session() as session:
        session.trust_env = False
        with session.post(analysis_reader()+'/internal/duplicates', json=body,
                          headers={'X-Studio-Reader-Token': token}, timeout=(3,20),
                          allow_redirects=False, stream=True) as response:
            if response.status_code == 409:
                return {'success':False, 'code':'HEALTH_STALE'}, 409
            if response.status_code not in (200,202):
                raise ValueError()
            raw = bytearray()
            for chunk in response.iter_content(65536):
                raw.extend(chunk)
                if len(raw)>2*1024*1024:
                    raise ValueError()
            result = json.loads(raw)
            if result.get('success') is not True:
                raise ValueError()
            if response.status_code == 202 and result.get('pending') is True:
                return {'success':True,'pending':True}, 202
    data = result['data']
    columns = keys + [c['name'] for c in scan['columns'] if c['name'] not in keys][(field_page-1)*40:field_page*40]
    if (data['columns'] != columns or data['group'] != group or data['page'] != page
            or data['field_page'] != field_page or data['groups'] != body['groups']
            or not 2 <= len(data['rows']) == len(data['positions']) <= 6
            or not all(type(n) is int and 1<=n<=snapshot['row_count'] for n in data['positions'])
            or len(data['different']) != len(columns) or not all(type(v) is bool for v in data['different'])
            or not all(len(row)==len(columns) and all(v is None or isinstance(v,str) and len(v)<=256
                                                      for v in row) for row in data['rows'])):
        raise ValueError()
    return {'success':True,'data':{k:data[k] for k in (
        'columns','rows','positions','different','group','groups','size','page','pages','field_page','field_pages','truncated')}}, 200


def duplicate_detail(actor, dataset_id, version, checked, group, page, field_page):
    from app.services.studio_native_stored import SnapshotStore

    def authorized_scan():
        items = health_control(actor, {'action':'list'})
        scan = next((item for item in items.get('data',[]) if item['id']==dataset_id),None)
        if not scan or items.get('success') is not True:
            raise PermissionError()
        return scan

    stale = {'success':False,'code':'HEALTH_STALE'}, 409
    scan = authorized_scan()
    if (scan['state']!='done' or scan['target']['version']!=version or scan['checked_at']!=checked
            or not scan['result'] or group>scan['result']['groups']):
        return stale
    store = SnapshotStore()
    snapshot = store.output(actor, dataset_id)
    if snapshot['output_version_id']!=version or snapshot['row_count']!=scan['row_count']:
        return stale
    response = _duplicate_page(snapshot, scan, group, page, field_page)
    if response[1]==200:
        store.output(actor, dataset_id)
        if authorized_scan()!=scan:
            return stale
    return response


@dataset_refresh_bp.get('/dataset-health/<uuid:dataset_id>/duplicates')
def dataset_duplicates(dataset_id):
    if not health_enabled():
        return _respond({'success':False,'code':'HEALTH_DISABLED'},404)
    try:
        actor = _principal()
        args = request.args
        if (set(args)!={'version','checked','group','page','field_page'} or any(len(args.getlist(k))!=1 for k in args)
                or not 1<=len(args['checked'])<=60 or len(args['version'])!=36
                or any(not s.isascii() or not s.isdigit() or not 1<=len(s)<=15 or int(s)<1
                       for s in (args['group'],args['page'],args['field_page']))):
            return _respond({'success':False,'code':'HEALTH_INVALID'},400)
        return _respond(*duplicate_detail(actor,str(dataset_id),args['version'],args['checked'],
                                          int(args['group']),int(args['page']),int(args['field_page'])))
    except PermissionError:
        return _respond({'success':False,'code':'HEALTH_ACCESS_DENIED'},403)
    except Exception:
        return _respond({'success':False,'code':'HEALTH_UNAVAILABLE'},503)


@dataset_refresh_bp.route('/analyze/<kind>/<uuid:dataset_id>', methods=['GET','POST'])
def dataset_analyze(kind,dataset_id):
    if os.getenv('STUDIO_ANALYZE') not in ('YES_LOCAL_ONLY','oss'):
        return _respond({'success':False,'code':'ANALYZE_DISABLED'},404)
    from app.services.dataset_analyze import execute
    from app.services.studio_pipelines import PipelineError
    try:
        actor = _principal()
        body = None
        if request.method=='POST':
            _mutating()
            request.max_content_length = 24576
            body = request.get_json(silent=True)
            if not isinstance(body,dict):
                return _respond({'success':False,'code':'ANALYZE_INVALID'},400)
        return _respond({'success':True,'data':execute(actor,kind,str(dataset_id),body)})
    except PermissionError:
        return _respond({'success':False,'code':'ANALYZE_DENIED'},403)
    except PipelineError as exc:
        if exc.http_status==409:
            return _respond({'success':False,'code':'ANALYZE_STALE'},409)
        if exc.http_status==403:
            return _respond({'success':False,'code':'ANALYZE_DENIED'},403)
        return _respond({'success':False,'code':str(exc)},exc.http_status)
    except Exception:
        return _respond({'success':False,'code':'ANALYZE_UNAVAILABLE'},503)


@dataset_refresh_bp.post('/analyze/<kind>/<uuid:dataset_id>/saved')
def saved_analysis(kind, dataset_id):
    from app.services.dataset_analyze import enabled
    from app.services.saved_analysis import command
    from app.services.studio_pipelines import PipelineError
    if not enabled():
        return _respond({'success': False, 'code': 'ANALYZE_DISABLED'}, 404)
    try:
        actor = _principal()
        _mutating()
        request.max_content_length = 24576
        result = command(actor, kind, str(dataset_id), request.get_json(silent=True))
        return _respond({'success': True, 'data': result})
    except PermissionError:
        return _respond({'success': False, 'code': 'ANALYZE_DENIED'}, 403)
    except PipelineError as exc:
        return _respond({'success': False, 'code': str(exc)}, exc.http_status)
    except Exception:
        return _respond({'success': False, 'code': 'ANALYZE_UNAVAILABLE'}, 503)


@dataset_refresh_bp.get('/lineage/references')
@dataset_refresh_bp.route('/lineage/<kind>/<uuid:dataset_id>',methods=['GET','POST'])
def lineage(kind=None,dataset_id=None):
    from app.services import studio_lineage
    if not studio_lineage.enabled():
        return _respond({'success':False,'code':'LINEAGE_DISABLED'},404)
    try:
        actor = _principal()
        body = None
        if request.method=='POST':
            _mutating()
            request.max_content_length=2048
            body=request.get_json(silent=True)
            if not isinstance(body,dict):
                raise ValueError()
        result = (studio_lineage.references(actor) if dataset_id is None else
                  studio_lineage.metadata(actor,kind,str(dataset_id),body))
        return _respond({'success':True,'data':result})
    except PermissionError:
        return _respond({'success':False,'code':'LINEAGE_DENIED'},403)
    except ValueError:
        return _respond({'success':False,'code':'LINEAGE_INVALID'},400)
    except Exception:
        return _respond({'success':False,'code':'LINEAGE_UNAVAILABLE'},503)
