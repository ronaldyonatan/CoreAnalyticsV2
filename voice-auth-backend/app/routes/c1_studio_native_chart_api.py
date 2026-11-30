"""Opt-in native chart persistence; source access checked by PostgreSQL."""
import hashlib
import hmac
import json
import os
import time
import uuid
from flask import Blueprint,request
from app.routes.c1_studio_native_connections_api import _principal
from app.routes.c1_studio_native_preview_api import _key,_respond
from app.routes.studio_connections_api import _mutating
from app.services.identity_pg_connection import identity_connect
from app.services.studio_chart_query import ChartQueryError,parse_chart_spec
from app.services import studio_imported_chart_parquet

native_chart_bp=Blueprint('c1_native_charts',__name__,url_prefix='/api/studio/native-charts')

@native_chart_bp.before_request
def enabled():
    if os.getenv('C1_STUDIO_NATIVE_CHARTS')!='YES_LOCAL_ONLY':
        return _respond({'success':False,'code':'CHART_NATIVE_DISABLED'},503)

@native_chart_bp.errorhandler(PermissionError)
def denied(exc):
    code='AUTH_REQUIRED' if str(exc)=='AUTH_REQUIRED' else 'DATA_STUDIO_FORBIDDEN'
    return _respond({'success':False,'code':code},401 if code=='AUTH_REQUIRED' else 403)

@native_chart_bp.errorhandler(ChartQueryError)
def invalid(exc):
    return _respond({'success':False,'code':str(exc)},getattr(exc,'http_status',400))

@native_chart_bp.errorhandler(Exception)
def unavailable(exc):
    return _respond({'success':False,'code':'CHART_METADATA_UNAVAILABLE'},503)


def gateway(actor,action,chart_id=None,**fields):
    payload=json.dumps({'action':action,**fields},separators=(',',':'),ensure_ascii=True,allow_nan=False)
    epoch,nonce=int(time.time()),uuid.uuid4()
    context=f'{actor}|CHART|{chart_id or "*"}|{epoch}|{nonce}'
    signature=hmac.new(_key(),f'studio-chart-draft-v1|{context}|{payload}'.encode(),hashlib.sha256).hexdigest()
    with identity_connect(application_name='c1_native_chart') as conn:
        if action not in ('GET','LIST'):conn.execute('SET TRANSACTION READ WRITE')
        result=conn.execute('SELECT ca_studio.c1_native_chart_draft(%s::uuid,%s::uuid,%s::bigint,%s::uuid,%s,%s)',
                            (actor,chart_id,epoch,nonce,payload,signature)).fetchone()[0]
    if not isinstance(result,dict):raise RuntimeError('CHART_METADATA_UNAVAILABLE')
    if result.get('success') is not True:
        code=result.get('code','CHART_METADATA_UNAVAILABLE')
        return _respond({'success':False,'code':code},403 if code=='CHART_ACCESS_DENIED' else 409)
    data=result['data'] if action in ('GET','LIST') else {k:v for k,v in result.items() if k!='success'}
    return _respond({'success':True,'data':data},201 if action=='CREATE' else 200)

@native_chart_bp.get('')
def index():return gateway(_principal(),'LIST')


@native_chart_bp.get('/imported/parquet')
def imported_parquet_index():
    actor = _principal()
    return _respond({'success':True,'data':studio_imported_chart_parquet.read_checkpoint(actor)})


@native_chart_bp.get('/imported/parquet/<uuid:chart_id>/preview')
def imported_parquet_preview(chart_id):
    actor = _principal()
    if request.args:
        raise ChartQueryError('CHART_INPUT_INVALID')
    return _respond({'success':True,'data':studio_imported_chart_parquet.preview(actor,str(chart_id))})


@native_chart_bp.get('/<uuid:chart_id>')
def get(chart_id):return gateway(_principal(),'GET',chart_id)

@native_chart_bp.post('')
def create():return save(None)

@native_chart_bp.put('/<uuid:chart_id>')
def update(chart_id):return save(chart_id)


def save(chart_id):
    actor=_principal();_mutating();body=request.get_json(silent=True)
    keys={'name','config'} if chart_id is None else {'name','config','expected_version'}
    if not isinstance(body,dict) or set(body)!=keys or not isinstance(body.get('name'),str) or not 1<=len(body['name'].strip())<=150:
        raise ChartQueryError('CHART_INPUT_INVALID')
    if chart_id is not None and (type(body['expected_version']) is not int or not 1<=body['expected_version']<2147483647):
        raise ChartQueryError('CHART_VERSION_INVALID')
    spec=parse_chart_spec(body['config'], allow_stored=True)
    try:spec['dataset_id']=str(uuid.UUID(spec['dataset_id']))
    except (ValueError,TypeError,AttributeError):raise ChartQueryError('CHART_DATASET_ID_INVALID') from None
    if spec.get('custom_columns'):
        from app.services.studio_chart_parquet import execute_parquet_chart
        from app.services.studio_native_stored import SnapshotStore
        from app.services.studio_pipeline_pg_outputs import NativePipelineOutputs
        store = SnapshotStore() if spec['dataset_kind'] == 'STORED' else NativePipelineOutputs()
        record = store.output(actor, spec['dataset_id'])
        execute_parquet_chart(actor, record, {**spec, 'limit': 1}, store=store, recheck=True)
    fields={'name':body['name'].strip(),'config':spec}
    if chart_id is not None:fields['expected_version']=body['expected_version']
    return gateway(actor,'UPDATE' if chart_id else 'CREATE',chart_id or uuid.uuid4(),**fields)

@native_chart_bp.delete('/<uuid:chart_id>')
def archive(chart_id):
    actor=_principal();_mutating()
    return gateway(actor,'ARCHIVE',chart_id)
