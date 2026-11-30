"""Verify BEAM metadata and perform the explicitly requested schedule pause."""
import contextlib
import hashlib
import json
import os
import re
import sys
import time
import uuid
from collections import defaultdict
from datetime import datetime, timezone

from app.clients.core_api_client import core_api
from app.services.studio_batch_bindings import validate_batch_graph
from app.services.studio_bounded_source_query import parse_bounded_query
from app.services.studio_charts import get_chart
from app.services.studio_connections import _rows
from app.services.studio_dataset_ingest import jobs as ingest_jobs
from app.services.studio_dataset_query_metadata import read_script_definition
from app.services.studio_object_access import AccessError, execute, require_access
from app.services.studio_pipelines import PipelineError, pipeline_store
from app.services.studio_row_access_lineage import output_dataset_lineage
from app.services.studio_row_access_metadata import get_policy_draft
from app.services.studio_scheduler import SchedulerError, list_schedules, toggle, validate_schedule
from app.services.studio_stored_preview import _count, _snapshot, _valid_jobs, StoredPreviewError


class VerificationError(ValueError):
    pass


def digest(value):
    return hashlib.sha256(json.dumps(value,sort_keys=True,separators=(',',':'),allow_nan=False).encode()).hexdigest()


def guid(value):
    return str(uuid.UUID(value))


def by_id(rows, field, code):
    indexed = {}
    for row in rows:
        identifier = guid(row[field])
        if identifier in indexed:
            raise VerificationError(code)
        indexed[identifier] = row
    return indexed


def access_keys(shares):
    return sorted((row['principal_type'].upper(),guid(row['principal_id']),row['access_role'].upper()) for row in shares)


def require_access_parity(admin, item):
    for attempt in range(3):
        try:
            remote = execute(admin,'GET',item['kind'],item['id'])
            break
        except AccessError as error:
            if str(error)!='BEAM_OWNERSHIP_UNAVAILABLE' or attempt==2:
                raise
            time.sleep(0.2*(attempt+1))
    if (remote.get('is_admin') is not True or guid(remote['owner_user_id']) != item['owner']
            or access_keys(remote['shares']) != access_keys(item['shares'])):
        raise VerificationError(f"BEAM_{item['kind']}_ACCESS_DRIFT")


def dataset_metadata(item, row):
    old = item['definition']
    for key in ('dataset_id','connection_id'):
        if guid(old[key]) != guid(row[key]):
            raise VerificationError('BEAM_DATASET_SOURCE_DRIFT')
    for key in ('source_schema','source_name','source_type','access_mode'):
        if old[key] != row[key]:
            raise VerificationError('BEAM_DATASET_SOURCE_DRIFT')
    if row['dataset_name'].strip() != item['name']:
        raise VerificationError('BEAM_DATASET_NAME_DRIFT')
    if item['query_digest'] is not None:
        live = read_script_definition(item['owner'],item['id'])
        if (live['dataset_id'] != item['id'] or live['connection_id'] != guid(row['connection_id'])
                or live['dialect'] != item['connector_type']
                or hashlib.sha256(live['query'].encode()).hexdigest() != item['query_digest']):
            raise VerificationError('BEAM_DATASET_QUERY_DRIFT')
    policy = get_policy_draft(item['owner'],item['id'])
    if policy.pop('dataset_id') != item['id']:
        raise VerificationError('BEAM_DATASET_POLICY_MISMATCH')
    policy['grants'] = sorted(policy['grants'],key=lambda grant:(grant['principal_type'],grant['principal_id']))
    for grant in policy['grants']:
        grant['values'] = sorted(grant['values'])
    description = row.get('description') or ''
    if not isinstance(description,str) or len(description)>1000:
        raise VerificationError('BEAM_DATASET_DESCRIPTION_INVALID')
    metadata = {'source_digest':digest(old),'pdp':policy,'description':description,
                'query_definition_verified':item['query_digest'] is not None}
    if item['query_digest'] is not None and old['access_mode']=='STORED':
        try:
            metadata['bounded_query'] = parse_bounded_query(live['query'],live['dialect'])
            metadata['query_text_digest'] = item['query_digest']
            metadata['bounded_query_evidence'] = 'VERIFIED_BEAM_TEXT'
        except ValueError:
            # Keep the verified definition for unsupported query shapes.
            pass
    return metadata


def schedule_metadata(item, row):
    keys = ('schedule_id','schedule_name','target_type','target_id','pipeline_version','frequency',
            'interval_minutes','time_of_day','week_day','month_day','enabled','week_days_mask','repeat_minutes')
    definition = validate_schedule({key:row.get(key) for key in keys})
    definition['schedule_id'] = guid(definition['schedule_id'])
    definition['target_id'] = guid(definition['target_id'])
    if definition['schedule_id'] != item['id']:
        raise VerificationError('BEAM_SCHEDULE_ID_MISMATCH')
    source_enabled = definition['enabled']
    definition['enabled'] = False
    return {'definition':definition,'source_enabled':source_enabled}


def stored_snapshot_metadata(item, policy, cached_jobs):
    if policy.get('active') is not False:
        return {'status':'STORED_SNAPSHOT_POLICY_UNSUPPORTED'}
    try:
        owner = item['owner']
        if owner not in cached_jobs:
            cached_jobs[owner] = _valid_jobs(owner)
        snapshot = _snapshot(owner,item['id'],cached_jobs[owner])
        timestamp = snapshot.get('finished_at') or snapshot.get('completed_at') or snapshot.get('updated_at')
        finished_at = datetime.fromisoformat(timestamp)
        if finished_at.tzinfo is None:
            finished_at = finished_at.replace(tzinfo=timezone.utc)
        count = _count(snapshot.get('row_count'))
        schema = snapshot.get('schema_json')
        if isinstance(schema,str):
            schema = json.loads(schema)
        if (count is None or type(item['connection_version']) is not int or item['connection_version']<1
                or (schema is not None and (not isinstance(schema,dict) or schema.get('type')!='struct'))):
            return {'status':'STORED_SNAPSHOT_METADATA_INVALID'}
        return {'status':'BEAM_OUTPUT_VERIFIED','reference':{
            'run_id':guid(snapshot['run_id']),'node_id':'output','row_count':count,'schema':schema,
            'finished_at':finished_at.astimezone(timezone.utc).isoformat(),
            'connection_id':guid(item['definition']['connection_id']),'connection_version':item['connection_version']}}
    except StoredPreviewError as exc:
        if str(exc)=='STORED_SNAPSHOT_NOT_READY':
            return {'status':'STORED_SNAPSHOT_NOT_READY'}
        return {'status':'STORED_SNAPSHOT_SOURCE_UNAVAILABLE'}
    except (AccessError,TypeError,ValueError,KeyError,PermissionError):
        return {'status':'STORED_SNAPSHOT_SOURCE_UNAVAILABLE'}


def schedule_handoff_status(actor, expected):
    try:
        schedules = by_id(list_schedules(actor),'schedule_id','BEAM_SCHEDULE_DUPLICATE')
        if set(schedules) != set(expected):
            raise VerificationError('BEAM_SCHEDULE_COVERAGE_CHANGED')
        definitions = {identifier: schedule_metadata({'id':identifier},row)
                       for identifier,row in schedules.items()}
        if any(item['definition'] != expected[identifier] for identifier,item in definitions.items()):
            raise VerificationError('BEAM_SCHEDULE_DEFINITION_DRIFT')
        enabled = sum(item['source_enabled'] or schedules[identifier].get('next_run_at') is not None
                      for identifier,item in definitions.items())
    except VerificationError:
        raise
    except Exception:
        raise VerificationError('BEAM_SCHEDULE_STATUS_UNAVAILABLE') from None
    status = {'total':len(schedules),'enabled':enabled}
    if not enabled:
        status['jobs_observed'] = observed_schedule_target_jobs(actor, expected.values())
    return status


def observed_schedule_target_jobs(actor, definitions):
    """Count pending runs visible to the schedule owner for the given targets."""
    targets = {kind:{d['target_id'] for d in definitions if d['target_type']==kind}
               for kind in ('PIPELINE','STORED')}
    pending = {}
    allowed = {'QUEUED','RUNNING','SUCCEEDED','FAILED','CANCELLED'}
    for kind,id_field,list_jobs in (('PIPELINE','pipeline_id',pipeline_store.jobs),('STORED','dataset_id',ingest_jobs)):
        if not targets[kind]:
            pending[kind] = 0
            continue
        try:
            jobs = list_jobs(actor)
            if not isinstance(jobs, list):
                raise TypeError('Invalid job list')
            statuses = [row.get('status') or row.get('job_status') for row in jobs
                        if guid(row[id_field]) in targets[kind]]
            pending[kind] = (sum(status in ('QUEUED','RUNNING') for status in statuses)
                             if all(status in allowed for status in statuses) else None)
        except (AccessError,ValueError,TypeError,KeyError):
            pending[kind] = None
    return pending


def pause_imported_schedules(actor, expected):
    def read_enabled():
        for attempt in range(3):
            try:
                rows = by_id(list_schedules(actor),'schedule_id','BEAM_SCHEDULE_DUPLICATE')
                break
            except (AccessError,SchedulerError) as error:
                status = error.status if isinstance(error,AccessError) else error.http_status
                if status < 500 or attempt == 2:
                    raise VerificationError('BEAM_SCHEDULE_STATUS_UNAVAILABLE') from None
        if set(rows) != set(expected):
            raise VerificationError('BEAM_SCHEDULE_COVERAGE_CHANGED')
        active = set()
        for identifier,row in rows.items():
            live = schedule_metadata({'id':identifier},row)
            if live['definition'] != expected[identifier]:
                raise VerificationError('BEAM_SCHEDULE_DEFINITION_DRIFT')
            if live['source_enabled'] or row.get('next_run_at') is not None:
                active.add(identifier)
        return active

    active = read_enabled()
    initial = len(active)
    # Validate the approved actor's write access for the complete active scope
    # before the first toggle. A pause never submits or cancels a run.
    for identifier in sorted(active):
        try:
            require_access(actor,'SCHEDULE',identifier,'edit')
        except AccessError as error:
            code = 'BEAM_SCHEDULE_PAUSE_FORBIDDEN' if error.status < 500 else 'BEAM_SCHEDULE_ACCESS_UNAVAILABLE'
            raise VerificationError(code) from None
    for _ in range(3):
        if not active:
            break
        for identifier in sorted(active):
            try:
                toggle(actor,identifier,False)
            except (AccessError,SchedulerError):
                # An HTTP failure can arrive after the update commits. Read
                # the complete scope before retrying any remaining toggles.
                continue
        active = read_enabled()

    return {'total':len(expected),'enabled':len(active),'paused':initial-len(active),
            'jobs_observed':observed_schedule_target_jobs(actor, expected.values())}


def pipeline_readiness(document, datasets):
    graph = document['graph']
    if graph is None:
        return 'DRAFT'
    try:
        validate_batch_graph(graph)
    except ValueError:
        return 'UNSUPPORTED_TRANSFORM'
    if any('destination' in output for output in graph['outputs']):
        return 'UNSUPPORTED_DESTINATION'
    for source in graph['sources']:
        if source['kind'] == 'fixed':
            continue
        if source['kind'] != 'dataset':
            return 'UNSUPPORTED_INPUT_KIND'
        dataset = datasets.get(guid(source['dataset_id']))
        if dataset is None:
            return 'SOURCE_DEFINITION_MISSING'
        if (dataset['definition']['access_mode'] != 'DIRECT'
                or dataset['connector_type'] not in ('sqlserver','postgresql')):
            return 'SOURCE_RUNTIME_MISSING'
    return 'SUPPORTED_GRAPH'


def history_by_pipeline(rows, pipeline_ids):
    jobs = defaultdict(list)
    if not isinstance(rows,list) or len(rows)>500:
        raise VerificationError('BEAM_PIPELINE_HISTORY_INVALID')
    seen = set()
    for row in rows:
        status = row['status']
        if status not in ('QUEUED','RUNNING','SUCCEEDED','FAILED','CANCELLED'):
            raise VerificationError('BEAM_PIPELINE_HISTORY_INVALID')
        if status in ('QUEUED','RUNNING'):
            continue
        pipeline_id,run_id = guid(row['pipeline_id']),guid(row['run_id'])
        if pipeline_id not in pipeline_ids or run_id in seen:
            raise VerificationError('BEAM_PIPELINE_HISTORY_REFERENCE_INVALID')
        seen.add(run_id)
        version = row['version']
        if type(version) is not int or version<1:
            raise VerificationError('BEAM_PIPELINE_HISTORY_INVALID')
        entry = {'run_id':run_id,'pipeline_id':pipeline_id,'status':status,'version':version}
        for key in ('created_at','started_at','finished_at'):
            value = row.get(key)
            if value is None and key!='created_at':
                entry[key] = None
                continue
            date = datetime.fromisoformat(value)
            if date.tzinfo is None:
                date = date.replace(tzinfo=timezone.utc)
            entry[key] = date.astimezone(timezone.utc).isoformat()
        code = row.get('error_code')
        entry['error_code'] = code if isinstance(code,str) and re.fullmatch(r'[A-Z][A-Z0-9_]{1,63}',code) else None
        jobs[pipeline_id].append(entry)
    return jobs


def chart_parquet_reference(actor, output_id):
    try:
        record = pipeline_store.output(actor,guid(output_id),require_row_policy=True)
    except (AccessError, PipelineError) as exc:
        status = exc.status if isinstance(exc,AccessError) else exc.http_status
        return {'status':'BEAM_OUTPUT_ACCESS_BLOCKED' if status in (403,404) else 'BEAM_OUTPUT_UNAVAILABLE'}
    try:
        reference = {
            'output_version_id':guid(record['output_version_id']),
            'run_id':guid(record['run_id']),
            'pipeline_id':guid(record['pipeline_id']),
            'version':record['version'],
            'node_id':record['output_node_id'],
            'row_count':record['row_count'],
            'schema':json.loads(record['schema_json']),
        }
    except (KeyError,ValueError,TypeError):
        return {'status':'BEAM_OUTPUT_METADATA_INVALID'}
    if (reference['output_version_id']!=guid(output_id) or type(reference['version']) is not int
            or reference['version']<1 or type(reference['row_count']) is not int or reference['row_count']<0
            or not isinstance(reference['node_id'],str) or not 1<=len(reference['node_id'])<=80
            or not isinstance(reference['schema'],dict) or reference['schema'].get('type')!='struct'):
        return {'status':'BEAM_OUTPUT_METADATA_INVALID'}
    try:
        producing = pipeline_store.get(actor,reference['pipeline_id'],reference['version'])
        if producing['version'] != reference['version']:
            raise ValueError('BEAM_OUTPUT_VERSION_MISMATCH')
        document = producing['document']
        reference['source_datasets'] = sorted(output_dataset_lineage(document['graph'],reference['node_id']))
        reference['pipeline_document_digest'] = digest(document)
    except (AccessError,ValueError,TypeError,KeyError,PermissionError):
        return {'status':'BEAM_OUTPUT_LINEAGE_UNAVAILABLE'}
    return {'status':'BEAM_OUTPUT_VERIFIED','reference':reference,'producing_document':document}


def list_datasets_for_verification(actor):
    dataset_response = core_api.session.post(
        core_api.url,json={'Mode':'CoreStudioDatasetList','Payload':json.dumps({'UserID':actor})},
        timeout=core_api.timeout)
    dataset_response.raise_for_status()
    return by_id(_rows(dataset_response.json()),'dataset_id','BEAM_DATASET_DUPLICATE')


def collect_stored_snapshots(request):
    actor = request['actor']
    owner_datasets = {}
    cached_jobs = {}
    result = []
    for item in request['objects']:
        identifier = item['id']
        try:
            require_access_parity(actor,item)
            owner = item['owner']
            if owner not in owner_datasets:
                owner_datasets[owner] = list_datasets_for_verification(owner)
            payload = dataset_metadata(item,owner_datasets[owner][identifier])
            payload['access'] = {'owner':item['owner'],'shares':access_keys(item['shares'])}
            payload['stored_snapshot'] = stored_snapshot_metadata(item,payload['pdp'],cached_jobs)
        except Exception:
            payload = {'stored_snapshot':{'status':'STORED_SNAPSHOT_SOURCE_UNVERIFIED'}}
        result.append({'kind':'DATASET','id':identifier,'catalog_version':item['catalog_version'],'payload':payload})
    return result


def collect(request):
    actor = request['actor']
    items = request['objects']
    known = {(item['kind'],item['id']):item for item in items}
    try:
        schedule_rows = list_schedules(actor)
    except Exception:
        raise VerificationError('BEAM_SCHEDULE_METADATA_UNAVAILABLE') from None
    schedules = by_id(schedule_rows,'schedule_id','BEAM_SCHEDULE_DUPLICATE')
    datasets = list_datasets_for_verification(actor)
    dataset_items = {item['id']:item for item in items if item['kind']=='DATASET'}
    jobs = history_by_pipeline(pipeline_store.jobs(actor),{item['id'] for item in items if item['kind']=='PIPELINE'})
    for kind, rows in (('DATASET',datasets),('SCHEDULE',schedules)):
        if set(rows) != {item['id'] for item in items if item['kind']==kind}:
            raise VerificationError(f'BEAM_{kind}_COVERAGE_CHANGED')

    revisions = defaultdict(set)
    for row in schedules.values():
        target_id = guid(row['target_id'])
        if row['target_type'] == 'PIPELINE':
            revisions[target_id].add(row['pipeline_version'])
            target_kind = 'PIPELINE'
        elif row['target_type'] == 'STORED':
            target_kind = 'DATASET'
        else:
            raise VerificationError('BEAM_SCHEDULE_TARGET_UNSUPPORTED')
        if (target_kind,target_id) not in known:
            raise VerificationError('BEAM_SCHEDULE_TARGET_MISSING')

    result = []
    snapshot_jobs = {}
    for item in items:
        kind, identifier = item['kind'],item['id']
        try:
            require_access_parity(actor,item)
            if kind == 'DATASET':
                payload = dataset_metadata(item,datasets[identifier])
                if item['definition']['access_mode']=='STORED':
                    payload['stored_snapshot'] = stored_snapshot_metadata(item,payload['pdp'],snapshot_jobs)
            elif kind == 'SCHEDULE':
                payload = schedule_metadata(item,schedules[identifier])
            elif kind == 'PIPELINE':
                live = pipeline_store.get(item['owner'],identifier)
                if live['version'] != item['source_version'] or live['document'] != item['definition']:
                    raise VerificationError('BEAM_PIPELINE_DEFINITION_DRIFT')
                pinned = {}
                for version in sorted(revisions[identifier] - {live['version']}):
                    old = pipeline_store.get(item['owner'],identifier,version)
                    if old['version'] != version or old['document']['graph'] is None:
                        raise VerificationError('BEAM_PIPELINE_SCHEDULE_REVISION_MISMATCH')
                    pinned[str(version)] = old['document']
                payload = {'source_version':live['version'],'document_digest':digest(live['document']),
                           'native_graph':pipeline_readiness(live['document'],dataset_items),'pinned_revisions':pinned,
                           'supported_pinned_versions':[key for key,document in pinned.items()
                               if pipeline_readiness(document,dataset_items)=='SUPPORTED_GRAPH'],
                           'jobs':jobs[identifier]}
            elif kind == 'CHART':
                live = get_chart(item['owner'],identifier)
                if live['version'] != item['source_version'] or live['config'] != item['definition']:
                    raise VerificationError('BEAM_CHART_DEFINITION_DRIFT')
                payload = {'source_version':live['version'],'document_digest':digest(live['config']),
                           'dataset_kind':live['config']['dataset_kind']}
                if payload['dataset_kind']=='PARQUET':
                    payload['parquet'] = chart_parquet_reference(item['owner'],live['config']['dataset_id'])
            elif kind == 'CONNECTION':
                payload = {'access_verified':True}
            else:
                raise VerificationError('BEAM_OBJECT_TYPE_UNSUPPORTED')
        except VerificationError:
            raise
        except Exception:
            raise VerificationError(f'BEAM_{kind}_VERIFICATION_UNAVAILABLE') from None
        payload['access'] = {'owner':item['owner'],'shares':access_keys(item['shares'])}
        result.append({'kind':kind,'id':identifier,'catalog_version':item['catalog_version'],'payload':payload})
    pipelines = {row['id']:row['payload'] for row in result if row['kind']=='PIPELINE'}
    for row in result:
        artifact = row['payload'].get('parquet')
        if not artifact or artifact['status']!='BEAM_OUTPUT_VERIFIED':
            continue
        source = artifact['reference']
        document = artifact.pop('producing_document')
        pipeline = pipelines.get(source['pipeline_id'])
        if not pipeline or source['version']>pipeline['source_version']:
            artifact['status'] = 'BEAM_OUTPUT_LINEAGE_UNAVAILABLE'
            artifact.pop('reference')
            continue
        if source['version'] == pipeline['source_version']:
            if source['pipeline_document_digest'] != pipeline['document_digest']:
                raise VerificationError('BEAM_PIPELINE_OUTPUT_VERSION_DRIFT')
            continue
        version = str(source['version'])
        if pipeline['pinned_revisions'].setdefault(version,document) != document:
            raise VerificationError('BEAM_PIPELINE_OUTPUT_VERSION_DRIFT')
        if (version not in pipeline['supported_pinned_versions']
                and pipeline_readiness(document,dataset_items)=='SUPPORTED_GRAPH'):
            pipeline['supported_pinned_versions'].append(version)
        pipeline['supported_pinned_versions'].sort(key=int)
    return result


def main():
    # Existing BEAM client helpers can log payloads. Only sanitized results are
    # returned to the runner via the private subprocess pipe.
    request = json.load(sys.stdin)
    with open(os.devnull,'w') as sink,contextlib.redirect_stdout(sink),contextlib.redirect_stderr(sink):
        try:
            if request.get('mode') == 'schedule_handoff_status':
                result = {'success':True,'schedule_status':schedule_handoff_status(
                    request['actor'],request['definitions'])}
            elif request.get('mode') == 'pause_schedules':
                result = {'success':True,'schedule_status':pause_imported_schedules(
                    request['actor'],request['definitions'])}
            elif request.get('mode') == 'stored_snapshots':
                result = {'success':True,'rows':collect_stored_snapshots(request)}
            else:
                result = {'success':True,'rows':collect(request)}
        except VerificationError as exc:
            result = {'success':False,'code':str(exc)}
        except Exception:
            result = {'success':False,'code':'BEAM_METADATA_VERIFICATION_UNAVAILABLE'}
    json.dump(result,sys.stdout,allow_nan=False)


if __name__ == '__main__':
    main()
