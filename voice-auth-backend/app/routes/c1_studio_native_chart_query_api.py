"""Opt-in full-data chart aggregation for authorized native datasets."""
import hashlib
import hmac
import json
import os
import time
import uuid

from flask import Blueprint, request

from app.routes.c1_studio_native_connections_api import (_principal, _runtime_body, _source_policy,
                                                         dataset_call, recheck_sql_dataset, runtime_call,
                                                         sql_dataset_columns, sql_dataset_context)
from app.routes.c1_studio_native_preview_api import _key, _respond
from app.routes.studio_connections_api import _mutating, _target
from app.services.identity_pg_connection import identity_connect
from app.services.studio_chart_query import ChartQueryError, execute_direct_chart, parse_chart_spec
from app.services.studio_chart_parquet import execute_parquet_chart
from app.services.studio_pipeline_pg_outputs import NativePipelineOutputs
from app.services.studio_pipelines import PipelineError
from app.services.studio_native_stored import SnapshotStore
from app.services.studio_row_access_policy import RowAccessPolicyError, parse_resolved_policy

native_chart_query_bp = Blueprint('c1_native_chart_query',__name__,url_prefix='/api/studio/native-chart-query')


@native_chart_query_bp.before_request
def enabled():
    if os.getenv('C1_STUDIO_NATIVE_CHART_QUERY') != 'YES_LOCAL_ONLY':
        return _respond({'success':False,'code':'CHART_NATIVE_QUERY_DISABLED'},503)


@native_chart_query_bp.errorhandler(PermissionError)
def denied(exc):
    code = 'AUTH_REQUIRED' if str(exc)=='AUTH_REQUIRED' else 'DATA_STUDIO_FORBIDDEN'
    return _respond({'success':False,'code':code},401 if code=='AUTH_REQUIRED' else 403)


@native_chart_query_bp.errorhandler(ChartQueryError)
@native_chart_query_bp.errorhandler(PipelineError)
@native_chart_query_bp.errorhandler(RowAccessPolicyError)
def invalid(exc):
    return _respond({'success':False,'code':str(exc)},getattr(exc,'http_status',400))


@native_chart_query_bp.errorhandler(Exception)
def unavailable(exc):
    return _respond({'success':False,'code':'CHART_SERVICE_UNAVAILABLE'},503)


def _catalog(actor):
    epoch,nonce=int(time.time()),uuid.uuid4()
    signature=hmac.new(_key(),f'{actor}|DATASET|*|{epoch}|{nonce}'.encode(),hashlib.sha256).hexdigest()
    with identity_connect(application_name='c1_native_chart_catalog') as conn:
        result=conn.execute('SELECT ca_studio.c1_native_direct_catalog(%s::uuid,%s::bigint,%s::uuid,%s)',
                            (actor,epoch,nonce,signature)).fetchone()[0]
    if not isinstance(result,dict) or result.get('success') is not True or not isinstance(result.get('data'),list):
        raise PermissionError('DATA_STUDIO_FORBIDDEN')
    return result['data']


def _direct_dataset(actor, dataset_id):
    rows=[row for row in _catalog(actor) if str(row.get('dataset_id','')).lower()==dataset_id]
    if len(rows)!=1:
        raise PermissionError('DATA_STUDIO_FORBIDDEN')
    row=rows[0]
    connection_id=str(uuid.UUID(str(row['connection_id'])))
    definition=dataset_call(actor,'GET',connection_id,dataset_id)
    records=definition.get('data') if isinstance(definition,dict) and definition.get('success') is True else None
    if not isinstance(records,list) or len(records)!=1:
        raise PermissionError('DATA_STUDIO_FORBIDDEN')
    source=records[0]
    if str(source.get('dataset_id','')).lower()!=dataset_id:
        raise PermissionError('DATA_STUDIO_FORBIDDEN')
    return connection_id,source


def _sql_context(actor, dataset_id):
    try:
        return sql_dataset_context(actor,dataset_id)
    except ValueError as exc:
        if str(exc) == 'NATIVE_CONNECTION_INACTIVE':
            raise ChartQueryError('CHART_SOURCE_UNAVAILABLE',409) from None
        raise


@native_chart_query_bp.get('/datasets/<uuid:dataset_id>/columns')
def columns(dataset_id):
    actor=_principal();dataset_id=str(dataset_id)
    if set(request.args)-{'kind'} or len(request.args.getlist('kind'))>1:
        raise ChartQueryError('CHART_INPUT_INVALID')
    kind=request.args.get('kind','DIRECT')
    if kind in ('PARQUET', 'STORED'):
        store = SnapshotStore() if kind == 'STORED' else NativePipelineOutputs()
        record = store.output(actor, dataset_id)
        try:
            fields=json.loads(record['schema_json'])['fields']
            if not isinstance(fields,list):raise ValueError
            fields=[{'name':f['name'],'type':f['type'] if isinstance(f['type'],str) else json.dumps(f['type'])} for f in fields]
        except (KeyError,ValueError,TypeError):raise ChartQueryError('CHART_SCHEMA_UNAVAILABLE',503) from None
        store.output(actor,dataset_id)
    elif kind=='DIRECT':
        context = _sql_context(actor,dataset_id)
        if context is not None:
            body = _runtime_body(context,context['connection_id'])
            with _source_policy():
                _,fields,_ = sql_dataset_columns(body['connector_type'],_target(body),context['source'])
            recheck_sql_dataset(actor,dataset_id,context)
            return _respond({'success':True,'data':{'columns':fields,'dataset_id':dataset_id,'kind':kind}})
        connection_id,source=_direct_dataset(actor,dataset_id)
        target_record=runtime_call(actor,'SOURCE_TARGET',connection_id)
        if target_record.get('success') is not True:raise PermissionError('DATA_STUDIO_FORBIDDEN')
        body=_runtime_body(target_record,connection_id);connector=body.get('connector_type')
        if connector!='typesense':raise ChartQueryError('CHART_DATASET_KIND_INVALID')
        selected={'schema':source['schema'],'name':source['name'],'type':source['type']}
        with _source_policy():
            from app.connectors.typesense_source import _client, _metadata
            _,fields,_=_metadata(_client(_target(body)),selected)
        if runtime_call(actor,'CHECK_SOURCE',connection_id,target_record['version']).get('success') is not True:
            raise PermissionError('DATA_STUDIO_FORBIDDEN')
        if _direct_dataset(actor,dataset_id)!=(connection_id,source):raise PermissionError('DATA_STUDIO_FORBIDDEN')
    else:raise ChartQueryError('CHART_DATASET_KIND_INVALID')
    return _respond({'success':True,'data':{'columns':fields,'dataset_id':dataset_id,'kind':kind}})


@native_chart_query_bp.post('')
def query():
    actor=_principal()
    _mutating()
    spec=parse_chart_spec(request.get_json(silent=True), allow_stored=True, dashboard_points=True)
    try:
        spec['dataset_id']=str(uuid.UUID(spec['dataset_id']))
    except (TypeError,ValueError,AttributeError):
        raise ChartQueryError('CHART_DATASET_ID_INVALID') from None
    if spec['dataset_kind'] in ('PARQUET', 'STORED'):
        store = SnapshotStore() if spec['dataset_kind'] == 'STORED' else NativePipelineOutputs()
        record=store.output(actor,spec['dataset_id'])
        data=execute_parquet_chart(actor,record,spec,store=store,recheck=True)
    else:
        context = _sql_context(actor,spec['dataset_id'])
        if context is not None:
            body = _runtime_body(context,context['connection_id'])
            restriction = parse_resolved_policy(context['restriction'])
            execute = execute_direct_chart
            if body['connector_type'] == 'postgresql':
                from app.services.studio_chart_postgresql import execute_postgresql_chart as execute
            with _source_policy():
                data = execute(_target(body),context['source'],spec,row_access=restriction)
            recheck_sql_dataset(actor,spec['dataset_id'],context)
            return _respond({'success':True,'data':data})
        connection_id,source=_direct_dataset(actor,spec['dataset_id'])
        target_record=runtime_call(actor,'SOURCE_TARGET',connection_id)
        if target_record.get('success') is not True:
            raise PermissionError('DATA_STUDIO_FORBIDDEN')
        target_body=_runtime_body(target_record,connection_id)
        if target_body.get('connector_type')!='typesense':
            raise ChartQueryError('CHART_DATASET_KIND_INVALID')
        from app.services.studio_chart_typesense import execute_typesense_chart
        with _source_policy():
            data=execute_typesense_chart(_target(target_body),{'schema':source['schema'],'name':source['name'],'type':source['type']},spec)
        if runtime_call(actor,'CHECK_SOURCE',connection_id,target_record['version']).get('success') is not True:
            raise PermissionError('DATA_STUDIO_FORBIDDEN')
        if _direct_dataset(actor,spec['dataset_id']) != (connection_id,source):
            raise PermissionError('DATA_STUDIO_FORBIDDEN')
    return _respond({'success':True,'data':data})
