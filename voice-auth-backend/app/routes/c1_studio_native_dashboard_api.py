"""Dashboard drafts and access-controlled publication for the native trial."""
import hashlib
import hmac
import json
import os
import time
import uuid
from flask import Blueprint,request
from werkzeug.exceptions import RequestEntityTooLarge
from app.routes.c1_studio_native_connections_api import _principal
from app.routes.c1_studio_native_preview_api import _key,_respond
from app.routes.studio_connections_api import _mutating
from app.services.identity_pg_connection import identity_connect
from app.services.studio_dashboard_designer import DashboardError,validate_document

native_dashboard_bp=Blueprint('c1_native_dashboards',__name__,url_prefix='/api/studio/native-designer/dashboards')

@native_dashboard_bp.before_request
def enabled():
    if os.getenv('C1_STUDIO_NATIVE_DASHBOARD_DRAFTS')!='YES_LOCAL_ONLY':
        return _respond({'success':False,'code':'DASHBOARD_NATIVE_DISABLED'},503)

@native_dashboard_bp.errorhandler(PermissionError)
def denied(exc):
    code='AUTH_REQUIRED' if str(exc)=='AUTH_REQUIRED' else 'DATA_STUDIO_FORBIDDEN'
    return _respond({'success':False,'code':code},401 if code=='AUTH_REQUIRED' else 403)

@native_dashboard_bp.errorhandler(DashboardError)
def invalid(exc):
    return _respond({'success':False,'code':str(exc)},exc.http_status)

@native_dashboard_bp.errorhandler(RequestEntityTooLarge)
def too_large(exc):
    return _respond({'success':False,'code':'DASHBOARD_DOCUMENT_TOO_LARGE'},413)

@native_dashboard_bp.errorhandler(Exception)
def unavailable(exc):
    return _respond({'success':False,'code':'DASHBOARD_SERVICE_UNAVAILABLE'},503)


def gateway(actor,action,dashboard_id=None,**fields):
    payload=json.dumps({'action':action,**fields},separators=(',',':'),ensure_ascii=True,allow_nan=False)
    epoch,nonce=int(time.time()),uuid.uuid4()
    context=f'{actor}|DASHBOARD|{dashboard_id or "*"}|{epoch}|{nonce}'
    signature=hmac.new(_key(),f'studio-dashboard-draft-v1|{context}|{payload}'.encode(),hashlib.sha256).hexdigest()
    with identity_connect(application_name='c1_native_dashboard') as conn:
        if action not in ('GET','LIST'):conn.execute('SET TRANSACTION READ WRITE')
        result=conn.execute('SELECT ca_studio.c1_native_dashboard_draft(%s::uuid,%s::uuid,%s::bigint,%s::uuid,%s,%s)',
                            (actor,dashboard_id,epoch,nonce,payload,signature)).fetchone()[0]
    if not isinstance(result,dict):raise RuntimeError('DASHBOARD_SERVICE_UNAVAILABLE')
    if result.get('success') is not True:
        code=result.get('code','DASHBOARD_SERVICE_UNAVAILABLE')
        return _respond({'success':False,'code':code},403 if code=='DASHBOARD_ACCESS_DENIED' else 409)
    data=result['data'] if action in ('GET','LIST') else {k:v for k,v in result.items() if k!='success'}
    return _respond({'success':True,'data':data},201 if action=='CREATE' else 200)

@native_dashboard_bp.get('')
def index():return gateway(_principal(),'LIST')

@native_dashboard_bp.get('/<uuid:dashboard_id>')
def get(dashboard_id):return gateway(_principal(),'GET',dashboard_id)

@native_dashboard_bp.post('')
def create():return save(None)

@native_dashboard_bp.put('/<uuid:dashboard_id>')
def update(dashboard_id):return save(dashboard_id)


def save(dashboard_id):
    actor=_principal();_mutating();request.max_content_length=8_000_000
    body=request.get_json(silent=True)
    keys=({'name','document'}, {'name','document','dashboard_id'}) if dashboard_id is None else ({'name','document','expected_version'},)
    if not isinstance(body,dict) or set(body) not in keys or not isinstance(body.get('name'),str) or not 1<=len(body['name'].strip())<=150:
        raise DashboardError('DASHBOARD_INPUT_INVALID')
    if dashboard_id is None and 'dashboard_id' in body:
        try: dashboard_id=uuid.UUID(body['dashboard_id'])
        except (ValueError,TypeError,AttributeError): raise DashboardError('DASHBOARD_INPUT_INVALID') from None
        action='CREATE'
    else: action='UPDATE' if dashboard_id else 'CREATE'
    if action=='UPDATE' and (type(body['expected_version']) is not int or not 1<=body['expected_version']<2147483647):
        raise DashboardError('DASHBOARD_VERSION_INVALID')
    definition=validate_document(body['document'])
    fields={'name':body['name'].strip(),'document':definition}
    if action=='UPDATE':fields['expected_version']=body['expected_version']
    return gateway(actor,action,dashboard_id or uuid.uuid4(),**fields)

@native_dashboard_bp.delete('/<uuid:dashboard_id>')
def archive(dashboard_id):
    actor=_principal();_mutating();body=request.get_json(silent=True)
    if not isinstance(body,dict) or set(body)!={'expected_version'} or type(body['expected_version']) is not int or not 1<=body['expected_version']<2147483648:
        raise DashboardError('DASHBOARD_VERSION_INVALID')
    return gateway(actor,'ARCHIVE',dashboard_id,expected_version=body['expected_version'])


def publication_gateway(actor, action, dashboard_id=None, **fields):
    payload = json.dumps({'action': action, **fields}, separators=(',', ':'), ensure_ascii=False)
    epoch, nonce = int(time.time()), uuid.uuid4()
    context = f'{actor}|DASHBOARD|{dashboard_id or "*"}|{epoch}|{nonce}'
    message = f'studio-dashboard-publication-v1|{context}|{payload}'
    signature = hmac.new(_key(), message.encode(), hashlib.sha256).hexdigest()
    with identity_connect(application_name='c1_native_dashboard_publication') as connection:
        if action in ('PUBLISH', 'UNPUBLISH', 'GRANT', 'REVOKE'):
            connection.execute('SET TRANSACTION READ WRITE')
        result = connection.execute(
            'SELECT ca_studio.c1_native_dashboard_publication(%s::uuid,%s::uuid,%s::bigint,%s::uuid,%s,%s)',
            (actor, dashboard_id, epoch, nonce, payload, signature),
        ).fetchone()[0]
    if result.get('success') is True:
        return _respond(result)
    return _respond(result, 403 if result.get('code') == 'DASHBOARD_ACCESS_DENIED' else 409)


@native_dashboard_bp.get('/folder')
def folder():
    return publication_gateway(_principal(), 'LIST')


@native_dashboard_bp.get('/<uuid:dashboard_id>/view')
def view(dashboard_id):
    return publication_gateway(_principal(), 'GET', dashboard_id)


@native_dashboard_bp.get('/<uuid:dashboard_id>/publication')
def publication_status(dashboard_id):
    return publication_gateway(_principal(), 'STATUS', dashboard_id)


@native_dashboard_bp.route('/<uuid:dashboard_id>/publication', methods=['PUT', 'DELETE'])
def change_publication(dashboard_id):
    actor = _principal()
    _mutating()
    request.max_content_length = 1024
    body = request.get_json(silent=True)
    if not isinstance(body, dict) or set(body) != {'expected_version', 'expected_published_version'}:
        raise DashboardError('DASHBOARD_VERSION_INVALID')
    version, published = body['expected_version'], body['expected_published_version']
    if (type(version) is not int or not 1 <= version < 2**31
            or (published is not None and (type(published) is not int or not 1 <= published < 2**31))):
        raise DashboardError('DASHBOARD_VERSION_INVALID')
    action = 'PUBLISH' if request.method == 'PUT' else 'UNPUBLISH'
    return publication_gateway(actor, action, dashboard_id, **body)


@native_dashboard_bp.get('/<uuid:dashboard_id>/publication/shares')
def publication_shares(dashboard_id):
    return publication_gateway(_principal(), 'SHARES', dashboard_id)


@native_dashboard_bp.get('/<uuid:dashboard_id>/publication/directory')
def publication_directory(dashboard_id):
    actor = _principal()
    kind = request.args.get('principal_type')
    search = request.args.get('search', '').strip()
    if kind not in ('USER', 'GROUP') or not 2 <= len(search) <= 100:
        raise DashboardError('DASHBOARD_INPUT_INVALID')
    return publication_gateway(actor, 'DIRECTORY', dashboard_id, principal_type=kind, search=search)


@native_dashboard_bp.route('/<uuid:dashboard_id>/publication/shares', methods=['POST', 'DELETE'])
def change_publication_share(dashboard_id):
    actor = _principal()
    _mutating()
    request.max_content_length = 1024
    body = request.get_json(silent=True)
    if not isinstance(body, dict) or set(body) != {'principal_type', 'principal_id'} or body['principal_type'] not in ('USER', 'GROUP'):
        raise DashboardError('DASHBOARD_INPUT_INVALID')
    try:
        principal_id = str(uuid.UUID(body['principal_id']))
    except (ValueError, TypeError, AttributeError):
        raise DashboardError('DASHBOARD_INPUT_INVALID') from None
    action = 'GRANT' if request.method == 'POST' else 'REVOKE'
    return publication_gateway(actor, action, dashboard_id, principal_type=body['principal_type'], principal_id=principal_id)
