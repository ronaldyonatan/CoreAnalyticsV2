"""Resolve authorized output versions here. The browser supplies analysis options only."""
import json
import os
from pathlib import Path
import re

import requests

from app.services.studio_native_stored import SnapshotStore
from app.services.studio_pipeline_pg_outputs import NativePipelineOutputs
from app.services.studio_pipelines import PipelineError

ERRORS = {400:'ANALYZE_INVALID',409:'ANALYZE_STALE',422:'ANALYZE_LIMIT',429:'ANALYZE_BUSY'}


def enabled():
    return ((os.getenv('STUDIO_PARQUET_STORAGE'), os.getenv('STUDIO_ANALYZE'))
            in (('local','YES_LOCAL_ONLY'), ('oss','oss'))
            and os.getenv('STUDIO_PARQUET_ALLOW_HTTP','').lower() == 'true'
            and os.getenv('C1_STUDIO_NATIVE_PIPELINE_DIRECT') == 'YES_LOCAL_ONLY'
            and os.getenv('C1_STUDIO_NATIVE_CONNECTIONS_ENABLED') == 'YES_LOCAL_ONLY')


def analysis_reader():
    if os.getenv('STUDIO_PARQUET_STORAGE') == 'oss':
        if os.getenv('STUDIO_PARQUET_READER_URL') != 'http://parquet-reader:8090':
            raise PermissionError()
        return 'http://parquet-reader:8090'
    return os.getenv('STUDIO_HEALTH_READER_URL','http://dataset-health-reader:8090')


def _read(record, spec, schema):
    token = Path(os.environ['STUDIO_PARQUET_READER_TOKEN_FILE']).read_text().strip()
    if not re.fullmatch(r'[A-Za-z0-9]{32,256}',token):
        raise PermissionError()
    body = dict(run_id=record['run_id'],node_id=record['output_node_id'],
                row_count=record['row_count'],version=record['output_version_id'],spec=spec)
    with requests.Session() as session:
        session.trust_env = False
        with session.post(analysis_reader()+'/internal/analyze',json=body,
                          headers={'X-Studio-Reader-Token':token},timeout=(3,30),
                          allow_redirects=False,stream=True) as response:
            if response.status_code in ERRORS:
                raise PipelineError(ERRORS[response.status_code],response.status_code)
            if response.status_code!=200:
                raise PipelineError('ANALYZE_UNAVAILABLE',503)
            raw = bytearray()
            for chunk in response.iter_content(65536):
                raw.extend(chunk)
                if len(raw)>4*1024*1024:
                    raise PipelineError('ANALYZE_LIMIT',422)
    result = json.loads(raw)
    if result.get('success') is not True or result.get('schema')!=schema:
        raise PipelineError('ANALYZE_STALE',409)
    data = result['data']
    if data['mode']!=spec['mode'] or not 0<=data['matched']<=record['row_count']:
        raise PipelineError('ANALYZE_UNAVAILABLE',503)
    return data


def execute(actor, kind, dataset_id, body):
    if not enabled():
        raise PermissionError()
    if kind=='stored':
        store = SnapshotStore()
    elif kind=='etl' and os.getenv('C1_STUDIO_NATIVE_PIPELINE_OUTPUTS')=='YES_LOCAL_ONLY':
        store = NativePipelineOutputs()
    else:
        raise PermissionError()
    # Same authorization as preview, including rejection of restricted stored inputs.
    record = store.output(actor,dataset_id)
    if record.get('archived') or record.get('row_policy_enabled'):
        raise PermissionError()
    schema = json.loads(record['schema_json'])
    version = record['output_version_id']
    if body is None:
        return dict(version=version,total=record['row_count'],
                    fields=[dict(name=f['name'],type=f['type']) for f in schema['fields']
                            if isinstance(f['type'],str)])
    if not isinstance(body,dict) or set(body)!={'version','spec'} or not isinstance(body['spec'],dict):
        raise PipelineError('ANALYZE_INVALID',400)
    if body['version']!=version:
        raise PipelineError('ANALYZE_STALE',409)
    data = _read(record,body['spec'],schema)
    if store.output(actor,dataset_id)!=record:
        raise PipelineError('ANALYZE_STALE',409)
    return data
