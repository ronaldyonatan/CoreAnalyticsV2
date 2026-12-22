"""Durable single-driver dispatcher. SQL leases fence catalog writes; Parquet is immutable."""
import json
import os
import signal
import sys
import subprocess
import threading
import time
import uuid
from pathlib import Path
from app.services.studio_pipelines import pipeline_store, validate_document, PipelineError
from app.services.studio_batch_bindings import bind_run



# Only fixed public codes are retained. Never log raw exceptions, JDBC traces, or source bindings.
PUBLIC_FAILURE_CODES=frozenset((
    'STORAGE_QUOTA','QUOTA_CHECK_UNAVAILABLE',
    'WINDOW_EMPTY_REQUIRES_REVIEW','WINDOW_DUPLICATE_KEY','WINDOW_REMOVALS_REQUIRE_REVIEW',
    'WINDOW_SCHEMA_MISMATCH','WINDOW_KEY_MOVED_ACROSS_BOUNDARY','WINDOW_READ_FAILED',
    'WINDOW_BASELINE_CHANGED','WINDOW_UNSUPPORTED','WINDOW_ROW_COUNT_MISMATCH','WINDOW_NULL_KEY_OR_DATE','WINDOW_OUT_OF_RANGE',
    'BATCH_DESTINATION_DRIVER_MISSING','BATCH_DESTINATION_IDENTIFIER_INVALID','BATCH_DESTINATION_TLS_REQUIRED','BATCH_DESTINATION_TABLE_NOT_FOUND',
    'BATCH_DESTINATION_TABLE_INVALID','BATCH_DESTINATION_TRANSACTIONAL_TABLE_REQUIRED','BATCH_DESTINATION_MAPPING_INVALID',
    'BATCH_DESTINATION_PRIMARY_KEY_REQUIRED','BATCH_DESTINATION_KEY_INVALID','BATCH_DESTINATION_DUPLICATE_KEY',
    'BATCH_DESTINATION_TYPE_UNSUPPORTED','BATCH_DESTINATION_COMMIT_UNCERTAIN','DESTINATION_CONNECTION_DENIED','DESTINATION_CONNECTION_CHANGED',
    'BATCH_RECOVERY_REQUIRED','BATCH_TIMEOUT','BATCH_DISPATCHER_STOPPED','BATCH_MANIFEST_INVALID','BATCH_MANIFEST_MISSING',
    'PIPELINE_NOT_READY','DATA_STUDIO_FORBIDDEN','BATCH_REQUEST_TOO_LARGE','BATCH_RESPONSE_TOO_LARGE',
    'UNTRUSTED_CERT_DISABLED','HOST_NOT_ALLOWED','SQL_HOST_INVALID','SQL_HOST_UNRESOLVABLE','SQL_HOST_BLOCKED',
    'SQL_NETWORK_NOT_ALLOWED','SQL_PRIVATE_DESTINATION_DISABLED','SQL_NETWORK_POLICY_REQUIRED','SQL_NETWORK_POLICY_INVALID','SQL_HOST_POLICY_INVALID',
    'SQL_PORT_NOT_ALLOWED','SQL_PORT_POLICY_INVALID','SQL_PORT_OR_TIMEOUT_INVALID','SQL_CREDENTIALS_INVALID',
    'SQL_CONNECTION_PARAMETER_INVALID','SQL_OPTIONS_INVALID','DATASET_NOT_FOUND','BATCH_SOURCE_NOT_AVAILABLE',
    'CONNECTION_UNAVAILABLE','CONNECTION_KEY_VERSION_UNSUPPORTED','DATASET_CONNECTION_METADATA_UNAVAILABLE',
    'BATCH_UNSUPPORTED_COMPONENT','BATCH_INVALID_PLAN','BATCH_INVALID_GRAPH','BATCH_INVALID_SOURCE','BATCH_SOURCE_NOT_FOUND',
    'BATCH_ROW_ACCESS_INVALID','ROW_ACCESS_COLUMN_UNAVAILABLE','ROW_ACCESS_COLUMN_TYPE_UNSUPPORTED',
    'BATCH_INVALID_SQL_SOURCE','BATCH_STORAGE_NOT_CONFIGURED','BATCH_STORAGE_PATH_INVALID','BATCH_OUTPUT_ALREADY_EXISTS',
    'BATCH_EXECUTION_FAILED','BATCH_DRIVER_START_FAILED','BATCH_DESTINATION_DUPLICATE_ID',
    'PIPELINE_OUTPUT_INVALID','PIPELINE_METADATA_UNAVAILABLE','PIPELINE_STATUS_INVALID','PIPELINE_UUID_TRANSPORT_REQUIRED',
))
PHASE_FAILURE_CODES={'VALIDATE':'BATCH_GRAPH_VALIDATION_FAILED','AUTHORIZE':'BATCH_ACCESS_CHECK_FAILED',
    'RECOVER':'BATCH_RECOVERY_FAILED','BIND_SOURCE':'BATCH_SOURCE_BIND_FAILED','EXECUTE':'BATCH_EXECUTION_FAILED',
    'REGISTER_OUTPUT':'BATCH_OUTPUT_REGISTRATION_FAILED'}


def failure_code(exc,phase):
    code=str(exc)
    return code if code in PUBLIC_FAILURE_CODES else PHASE_FAILURE_CODES.get(phase,'BATCH_EXECUTION_FAILED')


def driver_environment(environment):
    allowed={'PATH','HOME','JAVA_HOME','LANG','LC_ALL','DYLD_LIBRARY_PATH','SPARK_HOME','SPARK_CONF_DIR','_SPARK_AUTH_SECRET','STUDIO_BATCH_STORAGE_ROOT','STUDIO_SQLSERVER_JDBC_JAR','STUDIO_POSTGRESQL_JDBC_JAR','STUDIO_POSTGRESQL_ALLOWED_PORTS','STUDIO_SQL_ALLOW_PRIVATE','STUDIO_SQL_ALLOWED_NETWORKS','STUDIO_SQL_ALLOWED_PORTS','STUDIO_DATASET_QUERY_SQLSERVER_ENABLED','STUDIO_DATASET_QUERY_CONNECTION_ID','STUDIO_DATASET_QUERY_EXECUTION_LOGIN','STUDIO_SQLSERVER_QUERY_GUARD_JAR','STUDIO_SQL_SCRIPT_DATASET_DEV_ENABLED','STUDIO_SQL_SCRIPT_PREVIEW_DEV_CONNECTION_ID','STUDIO_SQL_SCRIPT_QUERY_TIMEOUT','STUDIO_SQL_SCRIPT_MAX_ROWS'}
    allowed.update({'STUDIO_FILE_SOURCE_ROOT','STUDIO_TYPESENSE_ALLOWED_NETWORKS','STUDIO_TYPESENSE_HTTP_ALLOWED_ENDPOINTS'})
    allowed.update({'STUDIO_POSTGRESQL_SCRIPT_DEV_CONNECTION_ID','STUDIO_POSTGRESQL_SCRIPT_DATASET_DEV_ENABLED','SPARK_SUBMIT_OPTS'})
    allowed.add('STUDIO_SQL_SCRIPT_ALL_CONNECTIONS_ENABLED')
    allowed.add('C1_NATIVE_SQLSERVER_QUERY_TRIAL')
    allowed.update({'STUDIO_PARQUET_STORAGE','STUDIO_PARQUET_OSS_BUCKET',
                    'STUDIO_PARQUET_OSS_ENDPOINT','STUDIO_PARQUET_OSS_PREFIX'})
    return {k:v for k,v in environment.items() if k in allowed or k.startswith('STUDIO_SPARK_')}



def driver_launch(environment):
    """Select a trusted, operator-configured driver; never accept shell commands."""
    mode=environment.get('STUDIO_BATCH_DRIVER_MODE','cluster')
    if mode=='cluster':
        return ['python3','/opt/coreanalytics/start_cluster.py','submit'],driver_environment(environment)
    if mode!='local':
        raise ValueError('BATCH_DRIVER_START_FAILED')
    python=Path(environment.get('STUDIO_BATCH_LOCAL_PYTHON',''))
    script=Path(environment.get('STUDIO_BATCH_LOCAL_SCRIPT',''))
    if not python.is_absolute() or not python.is_file() or not script.is_absolute() or not script.is_file() or script.name!='run_batch.py':
        raise ValueError('BATCH_DRIVER_START_FAILED')
    if not environment.get('STUDIO_SPARK_MASTER','').startswith('local[') or not environment['STUDIO_SPARK_MASTER'].endswith(']'):
        raise ValueError('BATCH_DRIVER_START_FAILED')
    env=driver_environment(environment)
    env['PYTHONPATH']=str(script.parent)
    env['PYSPARK_PYTHON']=str(python)
    env['PYSPARK_DRIVER_PYTHON']=str(python)
    env['SPARK_LOCAL_IP']='127.0.0.1'
    return [str(python),str(script)],env

def candidate_publication(dispatcher, run):
    """Ask the database under the current worker lease. No user-controlled paths."""
    if os.getenv('STUDIO_PARQUET_STORAGE') != 'oss' or os.getenv('STUDIO_OSS_CANDIDATES') != '1':
        return None
    store = dispatcher.store
    lease = store._lease(dispatcher.worker_id, run)

    def stage(digest):
        return store._execute('SELECT ca_studio.oss_candidate_stage(%s::uuid,%s::uuid,%s::bigint,%s)',
                              (*lease, digest))[0]

    if not stage(None):
        return None
    return stage


def committed_outputs(root,run_id,graph, *, candidate=None):
    root=Path(root).resolve();directory=root/run_id;path=directory/'manifest.json'
    remote = (os.getenv('STUDIO_PARQUET_STORAGE', 'local') != 'local'
              and not any('destination' in output for output in graph['outputs']))
    if remote:
        from oss_parquet_storage import configured_storage
        storage = configured_storage()
        if candidate:
            storage = storage.candidates()
        manifest = storage.manifest(run_id)
        if manifest is None:return None
    else:
        if not path.exists():return None
        if directory.is_symlink() or path.is_symlink() or path.stat().st_size>1024*1024:raise ValueError('BATCH_MANIFEST_INVALID')
        manifest=json.loads(path.read_text())
    expected={o['id']:o['name'] for o in graph['outputs']}
    if manifest.get('version')!=1 or manifest.get('run_id')!=run_id or not isinstance(manifest.get('outputs'),list) or len(manifest['outputs'])!=len(expected):raise ValueError('BATCH_MANIFEST_INVALID')
    found=set();outputs=[]
    for index,item in enumerate(manifest['outputs']):
        definition=next((output for output in graph['outputs'] if output['id']==item.get('id')),None)
        if definition and 'destination' in definition:
            destination=definition['destination'];metrics=item.get('metrics')
            if (item.get('kind')!=destination['kind'] or item.get('name')!=definition['name']
                or item.get('connection_id')!=destination['connection_id'] or item.get('id') in found
                or not isinstance(metrics,dict) or not isinstance(item.get('schema'),dict)):
                raise ValueError('BATCH_MANIFEST_INVALID')
            if destination['kind']=='typesense':
                expected_collection=destination['collection']+('_'+run_id.replace('-','') if destination['mode']=='full_refresh' else '')
                if item.get('collection')!=expected_collection:raise ValueError('BATCH_MANIFEST_INVALID')
            elif item.get('table')!=destination['table'] or item.get('target_schema')!=destination['schema'] or item.get('mode')!=destination['mode']:
                raise ValueError('BATCH_MANIFEST_INVALID')
            if 'path' in item or item['schema'].get('type')!='struct' or not isinstance(item['schema'].get('fields'),list):
                raise ValueError('BATCH_MANIFEST_INVALID')
            if type(metrics.get('records_uncertain',0))is not int or metrics.get('records_uncertain',0)<0:raise ValueError('BATCH_MANIFEST_INVALID')
            for key in ('records_read','records_transformed','records_written','records_rejected','retries'):
                if type(metrics.get(key))is not int or metrics[key]<0:raise ValueError('BATCH_MANIFEST_INVALID')
            if metrics['records_written']+metrics['records_rejected']+metrics.get('records_uncertain',0)!=metrics['records_transformed']:raise ValueError('BATCH_MANIFEST_INVALID')
            found.add(item['id']);outputs.append(item);continue
        if item.get('id') not in expected or item['id'] in found or item.get('name')!=expected[item['id']] or item.get('path')!='output-'+str(index) or type(item.get('row_count'))is not int or item['row_count']<0 or not isinstance(item.get('schema'),dict) or item['schema'].get('type')!='struct':raise ValueError('BATCH_MANIFEST_INVALID')
        data=directory/item['path']
        if not remote and (not data.is_dir() or data.is_symlink() or not data.resolve().is_relative_to(root)):raise ValueError('BATCH_MANIFEST_INVALID')
        found.add(item['id']);outputs.append({**item,'path':run_id+'/'+item['path']})
    if candidate:
        from oss_parquet_storage import manifest_digest
        if not remote or not candidate(manifest_digest(manifest)):
            raise ValueError('BATCH_MANIFEST_INVALID')
        for output in outputs:
            output.pop('oss_sha256', None)
    return outputs


def authorize(owner):
    from app.services.auth_service import get_user_access_profile
    profile=get_user_access_profile(owner)
    if 'data_studio' not in {str(m.get('route_key','')).lower() for m in profile.get('menus',[]) if isinstance(m,dict)}:raise PermissionError('DATA_STUDIO_FORBIDDEN')


def bind(owner,run_id,graph,heartbeat=None):
    from app.routes.studio_datasets_api import _target
    from app.clients.core_api_client import core_api
    from app.services.studio_connections import _rows
    if heartbeat:heartbeat()
    rows=_rows(core_api._post_mode('CoreStudioDatasetList',{'UserID':owner})) if any(s['kind']=='dataset' for s in graph['sources']) else []
    from app.services.studio_object_access import visible_rows
    rows = visible_rows(owner, 'DATASET', rows, 'dataset_id')
    definitions={str(row['dataset_id']).lower():row for row in rows if row.get('dataset_id')}
    def target(user,connection):
        if heartbeat:heartbeat()
        dataset = next((row for row in definitions.values() if str(row.get('connection_id','')).lower() == str(connection).lower()), None)
        if dataset is None:raise PermissionError('DATASET_NOT_FOUND')
        result=_target(user,connection,dataset_id=dataset['dataset_id'])
        if heartbeat:heartbeat()
        return result
    if os.environ.get('STUDIO_DATASET_ROW_ACCESS_ENABLED','').strip().lower() == 'true':
        from app.services.studio_row_access_metadata import resolve_row_access
        return bind_run(owner,run_id,graph,definitions,target,row_access_resolver=resolve_row_access)
    return bind_run(owner,run_id,graph,definitions,target)


def terminate(process):
    # A dead Python launcher can leave its JVM alive; fence the entire driver group.
    try:os.killpg(process.pid,signal.SIGTERM)
    except ProcessLookupError:
        process.wait(timeout=5);return
    try:process.wait(timeout=3)
    except subprocess.TimeoutExpired:pass
    try:os.killpg(process.pid,signal.SIGKILL)
    except ProcessLookupError:pass
    process.wait(timeout=5)


class Dispatcher:
    def __init__(self,store=pipeline_store,root=None,command=None,authorize_owner=authorize,binder=None,timeout=3600,heartbeat_seconds=5,authorize_pipeline=None,prepare_driver_environment=None):
        self.store=store;self.root=Path(root or os.environ['STUDIO_BATCH_STORAGE_ROOT'])
        self.command=command
        self.prepare_driver_environment=prepare_driver_environment
        self.authorize=authorize_owner;self.authorize_pipeline=authorize_pipeline;self.worker_id=str(uuid.uuid4());self.stopping=False
        self.bind=binder or (lambda owner,run_id,graph:bind(owner,run_id,graph,lambda:self.store.heartbeat(self.worker_id,run_id)))
        self.timeout=max(1,min(int(timeout),86400));self.heartbeat_seconds=heartbeat_seconds
        self.window_ingest = None
        self.storage_guard = None

    def once(self):
        if self.window_ingest is not None:
            self.window_ingest.tick()
        job=self.store.claim(self.worker_id)
        if not job.get('has_job'):return False
        run_id=str(uuid.UUID(job['run_id']));process=None;lease=True;phase='VALIDATE'
        try:
            graph=validate_document(json.loads(job['graph_json']))['graph']
            if graph is None:raise ValueError('PIPELINE_NOT_READY')
            phase='AUTHORIZE'
            self.authorize(job['requested_by'])
            if self.authorize_pipeline is None:
                from app.services.studio_object_access import require_access
                require_access(job['requested_by'], 'PIPELINE', job.get('pipeline_id'), 'execute')
            else:
                self.authorize_pipeline(job['requested_by'],job.get('pipeline_id'),run_id,self.worker_id)
            if job.get('cancel_requested'):
                self.store.complete(self.worker_id,run_id,'CANCELLED');return True
            phase='RECOVER'
            external=any('destination' in output for output in graph['outputs'])
            if external and job.get('is_recovery'):raise ValueError('BATCH_RECOVERY_REQUIRED')
            if self.authorize_pipeline is not None and job.get('is_recovery') and any(source.get('kind')=='dataset' for source in graph['sources']):
                raise ValueError('BATCH_RECOVERY_REQUIRED')
            candidate = None if external else candidate_publication(self,run_id)
            outputs=committed_outputs(self.root,run_id,graph,candidate=candidate)
            if self.storage_guard:
                # Recovery may see files from an earlier attempt. Never remove
                # those when a plan has changed since the original dispatch.
                self.storage_guard.check()
            if outputs is not None:
                if external and self.authorize_pipeline is not None:raise ValueError('BATCH_RECOVERY_REQUIRED')
                if self.authorize_pipeline is not None:
                    self.authorize_pipeline(job['requested_by'],job.get('pipeline_id'),run_id,self.worker_id)
                self.store.complete(self.worker_id,run_id,'FAILED' if any((o.get('metrics',{}).get('records_rejected',0) or o.get('metrics',{}).get('records_uncertain',0) or o.get('metrics',{}).get('finalize_failed',False)) for o in outputs) else 'SUCCEEDED',outputs,error_code='BATCH_DESTINATION_REJECTED' if any((o.get('metrics',{}).get('records_rejected',0) or o.get('metrics',{}).get('records_uncertain',0) or o.get('metrics',{}).get('finalize_failed',False)) for o in outputs) else None);return True
            # An expired driver might still be running. Never rerun the same immutable run ID.
            if job.get('is_recovery'):raise ValueError('BATCH_RECOVERY_REQUIRED')
            phase='BIND_SOURCE'
            request=self.bind(job['requested_by'],run_id,graph)
            if self.window_ingest is not None and self.window_ingest.process(request, graph, job, candidate=candidate):
                return True
            payload=(json.dumps(request,ensure_ascii=False,allow_nan=False)+'\n').encode()
            # Up to four native inputs can carry private, validated PDP values.
            request_limit=8*1024*1024 if any('row_access' in source for source in request.get('sources',[])) else 1024*1024
            if len(payload)>request_limit:raise ValueError('BATCH_REQUEST_TOO_LARGE')
            heartbeat=self.store.heartbeat(self.worker_id,run_id)
            if heartbeat.get('cancel_requested'):
                self.store.complete(self.worker_id,run_id,'CANCELLED');return True
            if external and self.authorize_pipeline is not None:
                self.authorize_pipeline(job['requested_by'],job.get('pipeline_id'),run_id,self.worker_id)
            phase='EXECUTE'
            command,child_env=driver_launch(os.environ) if self.command is None else (self.command,driver_environment(os.environ))
            if self.prepare_driver_environment is not None:
                self.prepare_driver_environment(child_env,request)
            if candidate:
                child_env['STUDIO_BATCH_OSS_CANDIDATE'] = '1'
            if job.get('pipeline_id') and os.getenv('STUDIO_PIPELINE_PROGRESS') == 'YES_LOCAL_ONLY':
                child_env['STUDIO_BATCH_PROGRESS_ACTOR'] = str(uuid.UUID(job['requested_by']))
            if any(source.get('kind')=='file' for source in request.get('sources',[])):
                from app.services.studio_file_sources import root as file_root
                child_env['STUDIO_FILE_SOURCE_ROOT']=str(file_root())
            process=subprocess.Popen(command,stdin=subprocess.PIPE,stdout=subprocess.PIPE,stderr=subprocess.PIPE,env=child_env,start_new_session=True,cwd='/tmp')
            # Drain both streams without retaining logs or credentials, or risking pipe deadlock.
            output=bytearray();overflow=threading.Event()
            def drain(stream,retain=False):
                while True:
                    chunk=stream.read(65536)
                    if not chunk:break
                    if retain:
                        if len(output)+len(chunk)>3*1024*1024:overflow.set()
                        elif not overflow.is_set():output.extend(chunk)
                stream.close()
            readers=[threading.Thread(target=drain,args=(process.stdout,True),daemon=True),threading.Thread(target=drain,args=(process.stderr,),daemon=True)]
            for thread in readers:thread.start()
            def send():
                try:process.stdin.write(payload)
                except (BrokenPipeError,OSError):pass
                finally:
                    try:process.stdin.close()
                    except (BrokenPipeError,OSError):pass
            writer=threading.Thread(target=send,daemon=True);writer.start()
            started=time.monotonic();next_heartbeat=started
            while process.poll() is None:
                if self.stopping:raise ValueError('BATCH_DISPATCHER_STOPPED')
                if overflow.is_set():raise ValueError('BATCH_RESPONSE_TOO_LARGE')
                now=time.monotonic()
                if now-started>self.timeout:raise ValueError('BATCH_TIMEOUT')
                if now>=next_heartbeat:
                    try:heartbeat=self.store.heartbeat(self.worker_id,run_id)
                    except Exception:lease=False;raise
                    if heartbeat.get('cancel_requested'):
                        terminate(process);self.store.complete(self.worker_id,run_id,'CANCELLED');return True
                    if external and self.authorize_pipeline is not None:
                        self.authorize_pipeline(job['requested_by'],job.get('pipeline_id'),run_id,self.worker_id)
                    next_heartbeat=now+self.heartbeat_seconds
                time.sleep(0.1)
            for thread in readers:thread.join(timeout=3)
            writer.join(timeout=1)
            if overflow.is_set():raise ValueError('BATCH_RESPONSE_TOO_LARGE')
            try:result=json.loads(output)
            except (ValueError,UnicodeError):raise ValueError('BATCH_DRIVER_START_FAILED') from None
            if process.returncode!=0 or not isinstance(result,dict) or result.get('success') is not True:
                code=result.get('code') if isinstance(result,dict) else None
                raise ValueError(code if isinstance(code,str) and code in PUBLIC_FAILURE_CODES else 'BATCH_EXECUTION_FAILED')
            phase='REGISTER_OUTPUT'
            outputs=committed_outputs(self.root,run_id,graph,candidate=candidate)
            if outputs is None:raise ValueError('BATCH_MANIFEST_MISSING')
            if self.authorize_pipeline is not None:
                self.authorize_pipeline(job['requested_by'],job.get('pipeline_id'),run_id,self.worker_id)
            if self.storage_guard:
                self.storage_guard.check(run_id)
            rejected=any((output.get('metrics',{}).get('records_rejected',0) or output.get('metrics',{}).get('records_uncertain',0) or output.get('metrics',{}).get('finalize_failed',False)) for output in outputs)
            self.store.complete(self.worker_id,run_id,'FAILED' if rejected else 'SUCCEEDED',None if rejected and self.authorize_pipeline is not None else outputs,error_code='BATCH_DESTINATION_REJECTED' if rejected else None)
        except Exception as exc:
            if process is not None:terminate(process)
            if isinstance(exc,PipelineError) and str(exc)=='PIPELINE_LEASE_LOST':lease=False
            if lease:
                code=failure_code(exc,phase)
                print('PIPELINE_JOB_FAILED '+json.dumps({'run_id':run_id,'stage':phase,'code':code}),flush=True)
                try:self.store.complete(self.worker_id,run_id,'FAILED',error_code=code)
                except Exception:pass  # PostgreSQL recovery can reconcile after lease expiry.
        finally:
            release_claim = getattr(self.store, 'release_claim', None)
            if release_claim is not None:
                release_claim(self.worker_id, run_id)
        return True

    def run(self):
        for sig in (signal.SIGTERM,signal.SIGINT):signal.signal(sig,lambda *_:setattr(self,'stopping',True))
        queue_ready=None
        while not self.stopping:
            try:
                worked=self.once();ready=True
            except Exception:
                worked=False;ready=False
            if ready!=queue_ready:
                # Operational state only: no request payload, source data, or credential logging.
                print('PIPELINE_QUEUE_CONNECTED' if ready else 'PIPELINE_QUEUE_UNAVAILABLE',flush=True)
                queue_ready=ready
            if not worked:
                for _ in range(30):
                    if self.stopping:break
                    time.sleep(.1)


if __name__=='__main__':
    Dispatcher(timeout=os.getenv('STUDIO_BATCH_JOB_TIMEOUT','3600')).run()
