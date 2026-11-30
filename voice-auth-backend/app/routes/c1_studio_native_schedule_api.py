"""Opt-in inactive native schedule definitions; no background timer."""
import hashlib
import hmac
import json
import os
import time
import uuid
from flask import Blueprint,request
from psycopg import Error as PostgresError
from app.routes.c1_studio_native_connections_api import _principal
from app.routes.c1_studio_native_preview_api import _key,_respond
from app.routes.studio_connections_api import _mutating
from app.services.identity_pg_connection import identity_connect
from app.services.studio_scheduler import SchedulerError,validate_schedule

native_schedule_bp=Blueprint('c1_native_schedule',__name__,url_prefix='/api/studio/native-scheduler')

@native_schedule_bp.before_request
def enabled():
    if os.getenv('C1_STUDIO_NATIVE_SCHEDULE_DRAFTS')!='YES_LOCAL_ONLY':
        return _respond({'success':False,'code':'SCHEDULER_NATIVE_DISABLED'},503)

@native_schedule_bp.errorhandler(PermissionError)
def denied(exc):
    code='AUTH_REQUIRED' if str(exc)=='AUTH_REQUIRED' else 'DATA_STUDIO_FORBIDDEN'
    return _respond({'success':False,'code':code},401 if code=='AUTH_REQUIRED' else 403)

@native_schedule_bp.errorhandler(SchedulerError)
def invalid(exc):
    return _respond({'success':False,'code':str(exc)},exc.http_status)

@native_schedule_bp.errorhandler(Exception)
def unavailable(exc):
    return _respond({'success':False,'code':'SCHEDULER_METADATA_UNAVAILABLE'},503)


def gateway(actor, action, schedule_id=None, definition=None):
    payload=json.dumps({'action':action,**({'definition':definition} if definition is not None else {})},
                       separators=(',',':'),ensure_ascii=True,allow_nan=False)
    epoch,nonce=int(time.time()),uuid.uuid4()
    context=f'{actor}|SCHEDULE|{schedule_id or "*"}|{epoch}|{nonce}'
    signature=hmac.new(_key(),f'studio-schedule-draft-v1|{context}|{payload}'.encode(),hashlib.sha256).hexdigest()
    with identity_connect(application_name='c1_native_schedule') as conn:
        if action!='LIST':conn.execute('SET TRANSACTION READ WRITE')
        result=conn.execute('SELECT ca_studio.c1_native_schedule_draft(%s::uuid,%s::uuid,%s::bigint,%s::uuid,%s,%s)',
                            (actor,schedule_id,epoch,nonce,payload,signature)).fetchone()[0]
    if not isinstance(result,dict):raise RuntimeError('SCHEDULER_METADATA_UNAVAILABLE')
    if result.get('success') is not True:
        code=result.get('code','SCHEDULER_METADATA_UNAVAILABLE')
        return _respond({'success':False,'code':code},403 if code=='SCHEDULER_ACCESS_DENIED' else 409)
    data=result['data'] if action=='LIST' else {k:v for k,v in result.items() if k!='success'}
    return _respond({'success':True,'data':data},201 if action=='CREATE' else 200)


@native_schedule_bp.get('/status')
def status():
    _principal()
    return _respond({'success':True,'data':{'metadata_ready':True,
        'scheduler_running':os.getenv('C1_STUDIO_NATIVE_SCHEDULER_RUNTIME')=='YES_LOCAL_ONLY'}})


@native_schedule_bp.get('')
def list_schedules():
    return gateway(_principal(),'LIST')


@native_schedule_bp.get('/imported')
def imported_schedules():
    actor = _principal()
    epoch, nonce = int(time.time()), uuid.uuid4()
    signature = hmac.new(_key(), f'{actor}|SCHEDULE|*|{epoch}|{nonce}'.encode(), hashlib.sha256).hexdigest()
    with identity_connect(application_name='c1_native_schedule_snapshot') as connection:
        result = connection.execute(
            'SELECT ca_studio.c1_native_schedule_snapshot_read(%s::uuid,%s::bigint,%s::uuid,%s)',
            (actor, epoch, nonce, signature),
        ).fetchone()[0]
    if not isinstance(result, dict) or result.get('success') is not True:
        raise PermissionError('DATA_STUDIO_FORBIDDEN')
    return _respond(result)


@native_schedule_bp.get('/history')
def history():
    actor=_principal();epoch,nonce=int(time.time()),uuid.uuid4()
    signature=hmac.new(_key(),f'studio-schedule-history-v1|{actor}|{epoch}|{nonce}'.encode(),hashlib.sha256).hexdigest()
    with identity_connect(application_name='c1_native_schedule_history') as conn:
        result=conn.execute('SELECT ca_studio.c1_native_schedule_history(%s::uuid,%s::bigint,%s::uuid,%s)',
                            (actor,epoch,nonce,signature)).fetchone()[0]
    if not isinstance(result,dict) or result.get('success') is not True or not isinstance(result.get('data'),list):
        raise PermissionError('DATA_STUDIO_FORBIDDEN')
    return _respond({'success':True,'data':result['data']})


@native_schedule_bp.post('')
def save():
    actor=_principal();_mutating()
    definition=validate_schedule(request.get_json(silent=True))
    if definition['enabled'] or (definition['target_type']=='STORED'
                                   and os.getenv('C1_STUDIO_NATIVE_PIPELINE_DIRECT')!='YES_LOCAL_ONLY'):
        raise SchedulerError('SCHEDULER_NATIVE_DRAFT_ONLY',409)
    schedule_id=definition['schedule_id']
    action='UPDATE' if schedule_id else 'CREATE'
    return gateway(actor,action,str(uuid.UUID(schedule_id)) if schedule_id else str(uuid.uuid4()),definition)


@native_schedule_bp.post('/<uuid:schedule_id>/toggle')
def toggle(schedule_id):
    if os.getenv('C1_STUDIO_NATIVE_SCHEDULER_RUNTIME')!='YES_LOCAL_ONLY':
        return _respond({'success':False,'code':'SCHEDULER_NATIVE_RUNTIME_UNAVAILABLE'},503)
    actor=_principal();_mutating();body=request.get_json(silent=True)
    if not isinstance(body,dict) or set(body)!={'enabled'} or type(body['enabled']) is not bool:
        raise SchedulerError('SCHEDULER_INPUT_INVALID')
    epoch,nonce=int(time.time()),uuid.uuid4()
    context=f'{actor}|SCHEDULE|{schedule_id}|{epoch}|{nonce}'
    state='true' if body['enabled'] else 'false'
    signature=hmac.new(_key(),f'studio-schedule-toggle-v1|{context}|{state}'.encode(),hashlib.sha256).hexdigest()
    try:
        with identity_connect(application_name='c1_native_schedule_toggle') as conn:
            conn.execute('SET TRANSACTION READ WRITE')
            result=conn.execute('SELECT ca_studio.c1_native_schedule_toggle(%s::uuid,%s::uuid,%s::boolean,%s::bigint,%s::uuid,%s)',
                                (actor,schedule_id,body['enabled'],epoch,nonce,signature)).fetchone()[0]
    except PostgresError as exc:
        if exc.diag.constraint_name=='native_pipeline_archived':
            raise SchedulerError('PIPELINE_ARCHIVED',409) from None
        if exc.sqlstate=='P7S01':
            raise SchedulerError('SCHEDULER_BEAM_HANDOFF_PENDING',409) from None
        raise
    if not isinstance(result,dict):raise RuntimeError('SCHEDULER_METADATA_UNAVAILABLE')
    if result.get('success') is not True:
        code=result.get('code','SCHEDULER_METADATA_UNAVAILABLE')
        return _respond({'success':False,'code':code},403 if code=='SCHEDULER_ACCESS_DENIED' else 409)
    return _respond({'success':True,'data':{k:v for k,v in result.items() if k!='success'}})
