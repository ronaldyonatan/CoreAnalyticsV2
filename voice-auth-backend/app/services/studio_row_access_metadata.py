"""Signed row-policy resolution through BEAM, disabled until installed.

Dataset readers use this transport only behind the enforcement flag. Never log the
signed envelope, policy values, or database responses.
"""
import json
import os

from app.clients.core_api_client import CoreApiClient
from app.services.studio_object_access import _envelope, _guid, require_access
from app.services.studio_row_access_policy import RowAccessPolicyError, parse_resolved_policy, validate_policy_spec


def _call(actor, dataset_id, action, expected_code, **fields):
    envelope = _envelope({'Purpose':'DATASET_ROW_ACCESS_V1', 'Action':action,
                          'ActorUserID':actor, 'DatasetID':dataset_id, **fields})
    client = CoreApiClient()
    try:
        response = client.session.post(client.url, json={'Mode':'CoreStudioDatasetRowAccess',
            'Payload':json.dumps(envelope, ensure_ascii=True, separators=(',', ':'))}, timeout=client.timeout)
        response.raise_for_status()
        document = response.json()
        data = document.get('data') if isinstance(document, dict) else None
        row = data[0] if isinstance(data, list) and len(data)==1 else data if isinstance(data,dict) else None
        if (not isinstance(row,dict) or type(row.get('success')) not in (bool,int)
                or row['success'] != 1 or row.get('code') != expected_code):
            raise ValueError('invalid gateway response')
        if _guid(row.get('dataset_id')) != dataset_id:
            raise ValueError('mismatched dataset')
        return row
    except Exception:
        raise RowAccessPolicyError('ROW_ACCESS_LOOKUP_UNAVAILABLE') from None


def resolve_row_access(actor, dataset_id):
    if os.environ.get('STUDIO_DATASET_ROW_ACCESS_ENABLED', '').strip().lower() != 'true':
        raise RowAccessPolicyError('ROW_ACCESS_NOT_ENABLED')
    actor, dataset_id = _guid(actor), _guid(dataset_id)
    require_access(actor, 'DATASET', dataset_id, 'read')
    row = _call(actor, dataset_id, 'RESOLVE', 'DATASET_ROW_ACCESS_RESOLVED')
    try:
        return parse_resolved_policy(json.loads(row['policy_json']))
    except (ValueError, KeyError, TypeError):
        raise RowAccessPolicyError('ROW_ACCESS_LOOKUP_UNAVAILABLE') from None


def resolve_for_request(actor, dataset_id):
    """No-op until explicitly enabled; once enabled any lookup failure denies."""
    if os.environ.get('STUDIO_DATASET_ROW_ACCESS_ENABLED', '').strip().lower() != 'true':
        return None
    return resolve_row_access(actor, dataset_id)


def verify_before_response(actor, dataset_id, initial):
    """Fail closed if access or effective row values changed during a read."""
    if initial is None:
        if os.environ.get('STUDIO_DATASET_ROW_ACCESS_ENABLED', '').strip().lower() == 'true':
            raise RowAccessPolicyError('ROW_ACCESS_POLICY_CHANGED')
        return
    if resolve_row_access(actor, dataset_id) != initial:
        raise RowAccessPolicyError('ROW_ACCESS_POLICY_CHANGED')


def source_protected_for_pipeline(actor, dataset_id, pipeline_id, version, *, required=False):
    """Ask only if a source is protected, bound to an accessible version."""
    if not required and os.environ.get('STUDIO_DATASET_ROW_ACCESS_ENABLED', '').strip().lower() != 'true':
        raise RowAccessPolicyError('ROW_ACCESS_NOT_ENABLED')
    actor, dataset_id, pipeline_id = _guid(actor), _guid(dataset_id), _guid(pipeline_id)
    if type(version) is not int or version < 1:
        raise RowAccessPolicyError('ROW_ACCESS_LINEAGE_UNAVAILABLE')
    require_access(actor, 'PIPELINE', pipeline_id, 'read')
    row = _call(actor,dataset_id,'PIPELINE_SOURCE_STATUS','DATASET_ROW_ACCESS_SOURCE_STATUS',
                PipelineID=pipeline_id,PipelineVersion=version)
    if type(row.get('protected')) not in (bool,int) or row['protected'] not in (0,1):
        raise RowAccessPolicyError('ROW_ACCESS_LOOKUP_UNAVAILABLE')
    return bool(row['protected'])


def save_policy_draft(actor, dataset_id, spec, expected_version):
    """Store a disabled draft only. Does not activate row access."""
    if os.environ.get('STUDIO_DATASET_ROW_ACCESS_DRAFTS_ENABLED', '').strip().lower() != 'true':
        raise RowAccessPolicyError('ROW_ACCESS_DRAFTS_DISABLED')
    actor, dataset_id = _guid(actor), _guid(dataset_id)
    require_access(actor, 'DATASET', dataset_id, 'share')
    if type(expected_version) is not int or expected_version < 0:
        raise RowAccessPolicyError('ROW_ACCESS_VERSION_INVALID')
    checked = validate_policy_spec(spec)
    items = [{'principal_type':grant['principal_type'], 'principal_id':grant['principal_id'], 'value':value}
             for grant in checked['grants'] for value in grant['values']]
    row = _call(actor,dataset_id,'SET','DATASET_ROW_ACCESS_DRAFT_SAVED',
                Column=checked['column'],ExpectedVersion=expected_version,Enabled=0,Items=items)
    if type(row.get('version')) is not int or row['version'] < 1:
        raise RowAccessPolicyError('ROW_ACCESS_LOOKUP_UNAVAILABLE')
    return {'dataset_id':dataset_id,'version':row['version'],'active':False}


def get_policy_draft(actor, dataset_id):
    if os.environ.get('STUDIO_DATASET_ROW_ACCESS_DRAFTS_ENABLED', '').strip().lower() != 'true':
        raise RowAccessPolicyError('ROW_ACCESS_DRAFTS_DISABLED')
    actor, dataset_id = _guid(actor), _guid(dataset_id)
    require_access(actor, 'DATASET', dataset_id, 'share')
    row = _call(actor,dataset_id,'GET','DATASET_ROW_ACCESS_INFO')
    if row.get('version') is None and row.get('column_name') is None:
        return {'dataset_id':dataset_id,'exists':False,'version':0,'active':False,'column':'','grants':[]}
    try:
        version=row['version']
        if type(version) is not int or version < 1 or type(row.get('enabled')) not in (bool,int) or row['enabled'] not in (0,1):
            raise ValueError('unexpected draft state')
        items=json.loads(row['grants_json'])
        if not isinstance(items,list) or len(items)>1000: raise ValueError('invalid grants')
        grouped={}
        for item in items:
            if not isinstance(item,dict) or set(item)!={'principal_type','principal_id','allowed_value'}:
                raise ValueError('invalid grant')
            key=(item['principal_type'],_guid(item['principal_id']))
            grouped.setdefault(key,[]).append(item['allowed_value'])
        checked=validate_policy_spec({'column':row['column_name'],'grants':[
            {'principal_type':key[0],'principal_id':key[1],'values':values} for key,values in grouped.items()]})
        return {'dataset_id':dataset_id,'exists':True,'version':version,'active':bool(row['enabled']),**checked}
    except Exception:
        raise RowAccessPolicyError('ROW_ACCESS_LOOKUP_UNAVAILABLE') from None


def set_policy_active(actor, dataset_id, active, expected_version):
    if os.environ.get('STUDIO_DATASET_ROW_ACCESS_ENABLED', '').strip().lower() != 'true':
        raise RowAccessPolicyError('ROW_ACCESS_NOT_ENABLED')
    if type(active) is not bool or type(expected_version) is not int or expected_version < 1:
        raise RowAccessPolicyError('ROW_ACCESS_POLICY_INVALID')
    actor, dataset_id = _guid(actor), _guid(dataset_id)
    require_access(actor, 'DATASET', dataset_id, 'share')
    row = _call(actor,dataset_id,'ENABLE' if active else 'DISABLE','DATASET_ROW_ACCESS_STATE_SAVED',ExpectedVersion=expected_version)
    if (type(row.get('version')) is not int or row['version'] != expected_version+1
            or type(row.get('enabled')) not in (bool,int) or row['enabled'] not in (0,1) or bool(row['enabled']) != active):
        raise RowAccessPolicyError('ROW_ACCESS_LOOKUP_UNAVAILABLE')
    return {'dataset_id':dataset_id,'version':row['version'],'active':active}
