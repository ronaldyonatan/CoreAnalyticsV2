"""Private gateway driver. PySpark launches spark-submit after reading credential bindings from stdin."""
import json
import os
import sys
import tempfile
import re
from pathlib import Path
sys.path.insert(0,str(Path(__file__).resolve().parents[1]))
from app.batch_graph import execute_graph,validate_plan,BatchError
from app.execution_policy import batch_execution
from app.batch_sources import read_sources
from app.batch_storage import storage_root,publish_outputs,uuid_id

SCRIPT_FAILURE_CODES = {'QUERY_SOURCE_DISABLED','QUERY_SOURCE_CONFIGURATION_INVALID',
    'QUERY_RESULT_COLUMN_INVALID','QUERY_RESULT_DECIMAL_UNSUPPORTED','QUERY_RESULT_TYPE_UNSUPPORTED',
    'QUERY_RESULT_INVALID','QUERY_RESULT_DUPLICATE_COLUMN','QUERY_RESULT_ROW_LIMIT',
    'QUERY_RESULT_TIMEZONE_UNSUPPORTED','QUERY_RESULT_REQUIRED'}


def is_script_request(request):
    return (isinstance(request, dict) and isinstance(request.get('sources'), list)
            and any(isinstance(source, dict) and source.get('kind') in ('sqlserver_script', 'postgresql_script') for source in request['sources']))


def safe_script_failure(exc):
    code = str(exc)
    if code in SCRIPT_FAILURE_CODES:
        return code
    try:
        import pyodbc
        if isinstance(exc, pyodbc.Error):
            mapping = {'208':'QUERY_SQL_OBJECT_NOT_FOUND','207':'QUERY_SQL_COLUMN_NOT_FOUND',
                       '102':'QUERY_SQL_SYNTAX_ERROR','156':'QUERY_SQL_SYNTAX_ERROR','229':'QUERY_SQL_PERMISSION_DENIED'}
            for arg in exc.args:
                if isinstance(arg, str):
                    if arg in ('HYT00','HYT01'): return 'QUERY_SQL_TIMEOUT'
                    for number in re.findall(r'\((\d{2,5})\)', arg):
                        if number in mapping: return mapping[number]
    except ImportError:
        pass
    return 'BATCH_EXECUTION_FAILED'


def configured_jdbc_jars(environment):
    """Resolve explicitly configured drivers; query mode must have its guard."""
    jdbc = environment.get('STUDIO_SQLSERVER_JDBC_JAR')
    postgres = environment.get('STUDIO_POSTGRESQL_JDBC_JAR')
    guard = environment.get('STUDIO_SQLSERVER_QUERY_GUARD_JAR')
    if environment.get('STUDIO_DATASET_QUERY_SQLSERVER_ENABLED','').strip().lower() == 'true' and (not jdbc or not guard):
        raise BatchError('JDBC_DRIVER_NOT_CONFIGURED')
    jars = [path for path in (jdbc, postgres, guard) if path]
    for jar in jars:
        if not Path(jar).is_absolute() or not Path(jar).is_file():
            raise BatchError('JDBC_DRIVER_NOT_CONFIGURED')
    return jars


@batch_execution()
def run(request,spark=None):
    if not isinstance(request,dict) or set(request)!={'run_id','sources','nodes','outputs'}:raise BatchError('INVALID_REQUEST')
    if not isinstance(request['sources'],list) or any(not isinstance(s,dict) or not isinstance(s.get('id'),str) for s in request['sources']):raise BatchError('INVALID_REQUEST')
    uuid_id(request['run_id'])
    graph_outputs=[{k:v for k,v in output.items() if k!='destination'} for output in request['outputs']]
    validate_plan([s['id'] for s in request['sources']],request['nodes'],graph_outputs)
    protected_inputs=any('row_access' in source for source in request['sources'])
    if protected_inputs and any('destination' in output for output in request['outputs']):
        raise BatchError('ROW_ACCESS_INVALID')
    root=storage_root()
    if (root/request['run_id']).exists():raise BatchError('OUTPUT_ALREADY_EXISTS')
    progress = None
    if actor := os.environ.get('STUDIO_BATCH_PROGRESS_ACTOR'):
        from app.batch_progress import BatchProgress
        progress = BatchProgress(root, request['run_id'], actor)
    owned=spark is None
    if spark is None:
        from pyspark.sql import SparkSession
        builder=SparkSession.builder.appName('CoreAnalytics batch '+request['run_id']).config('spark.ui.enabled','false').config('spark.sql.session.timeZone','UTC').config('spark.redaction.regex','(?i)secret|password|token|access.key|username')
        if protected_inputs:
            builder=builder.config('spark.eventLog.enabled','false')
        # spark-submit controls master/resources. Local mode must be explicitly configured by the operator.
        configured=os.environ.get('STUDIO_SPARK_MASTER')
        if configured:builder=builder.master(configured)
        elif not os.environ.get('PYSPARK_GATEWAY_PORT'):raise BatchError('SPARK_MASTER_NOT_CONFIGURED','Gunakan spark-submit --master ... atau STUDIO_SPARK_MASTER yang ditentukan administrator.')
        tls_hosts = os.environ.get('STUDIO_SPARK_POSTGRESQL_TLS_HOSTS_FILE')
        if tls_hosts:
            if not re.fullmatch(r'/[A-Za-z0-9_./-]+',tls_hosts) or not Path(tls_hosts).is_file():
                raise BatchError('POSTGRESQL_TLS_CONFIGURATION_INVALID')
            # The file is private to this worker. Keep Spark's service ports on loopback.
            builder = (builder.config('spark.driver.extraJavaOptions',f'-Djdk.net.hosts.file={tls_hosts}')
                              .config('spark.driver.host','127.0.0.1')
                              .config('spark.driver.bindAddress','127.0.0.1'))
        jars=configured_jdbc_jars(os.environ)
        if jars:builder=builder.config('spark.jars',','.join(jars))
        spark=builder.getOrCreate()
    try:
        # Freeze each source once. Branches and multiple outputs then read the same staged data.
        with tempfile.TemporaryDirectory(prefix='.inputs-'+request['run_id']+'-',dir=root) as staging:
            script_sources=[item for item in request['sources'] if item.get('kind') in ('sqlserver_script','postgresql_script')]
            if script_sources:
                if len(request['sources'])!=1 or len(script_sources)!=1 or request['nodes'] or len(request['outputs'])!=1:
                    raise BatchError('INVALID_SOURCE')
                if script_sources[0]['kind'] == 'postgresql_script':
                    from app.postgresql_script_source import stage_source
                else:
                    from app.sql_script_source import stage_source
                query_path,_ = stage_source(script_sources[0],staging)
                frames={script_sources[0]['id']:spark.read.parquet(str(query_path))}
            else:
                files=[source for source in request['sources'] if source.get('kind')=='file']
                frames=read_sources(spark,[source for source in request['sources'] if source.get('kind')!='file'],root,staging) if len(files)<len(request['sources']) else {}
                if files:
                    from integration_runtime.files import read_batches
                    import hashlib
                    allowed=Path(os.environ.get('STUDIO_FILE_SOURCE_ROOT','/nonexistent')).resolve()
                    for index,source in enumerate(files):
                        path=Path(source['path'])
                        if path.is_symlink() or not path.is_file() or not path.resolve().is_relative_to(allowed):raise BatchError('FILE_SOURCE_INVALID')
                        digest=hashlib.sha256()
                        with path.open('rb') as stream:
                            for chunk in iter(lambda:stream.read(65536),b''):digest.update(chunk)
                        if digest.hexdigest()!=source['sha256']:raise BatchError('FILE_SOURCE_CHANGED')
                        normalized=Path(staging)/('file-'+str(index)+'.jsonl')
                        with normalized.open('w') as stream:
                            for batch in read_batches(path,source['format'],source['options'],source['columns']):
                                for row in batch:stream.write(json.dumps(dict(zip([c['name'] for c in source['columns']],row)),allow_nan=False)+'\n')
                        from pyspark.sql.types import StructType,StructField,StringType,LongType,DoubleType,BooleanType,DateType
                        types={'string':StringType,'integer':LongType,'double':DoubleType,'boolean':BooleanType,'date':DateType}
                        schema=StructType([StructField(c['name'],types[c['type']](),True) for c in source['columns']])
                        frames[source['id']]=spark.read.schema(schema).option('mode','FAILFAST').json(str(normalized))
            snapshots={}
            for index,(identifier,frame) in enumerate(frames.items()):
                if progress:
                    progress(identifier, 'READING')
                path=str(Path(staging)/('source-'+str(index)))
                frame.write.mode('errorifexists').parquet(path)
                snapshots[identifier]=spark.read.parquet(path)
                if progress:
                    progress(identifier, 'COMPLETE', {'main': snapshots[identifier].count()})
            outputs=execute_graph(snapshots,request['nodes'],graph_outputs,progress=progress)
            external=[output for output in request['outputs'] if 'destination' in output]
            if external:
                if len(outputs)!=1 or len(external)!=1:raise BatchError('DESTINATION_SINGLE_OUTPUT_REQUIRED')
                from app.batch_storage import publish_receipt
                config=external[0]['destination'];frame=outputs[0]['frame']
                if progress:
                    progress(outputs[0]['id'], 'WRITING')
                # Materialize only inside the temporary run scope to freeze all writes.
                path=str(Path(staging)/'destination-snapshot');frame.write.mode('errorifexists').parquet(path)
                frame=spark.read.parquet(path)
                from app.relational_destination import write_frame
                registry=dict.fromkeys(('sqlserver','postgresql','azure_sql','mysql','mariadb'),write_frame)
                if config['kind'] in registry:
                    stats=registry[config['kind']](config,frame,sum(f.count() for f in snapshots.values()))
                    receipt = publish_receipt(root,request['run_id'],{'id':outputs[0]['id'],'name':outputs[0]['name'],
                        'kind':config['kind'],'connection_id':config['connection_id'],'target_schema':config['schema'],
                        'table':config['table'],'mode':config['mode'],'metrics':stats,'schema':frame.schema.jsonValue()})
                    if progress:
                        progress(outputs[0]['id'], 'COMPLETE', {'main': stats['records_written']})
                    return receipt
                if config['kind']!='typesense':raise BatchError('DESTINATION_INVALID')
                from integration_runtime.typesense import TypesenseDestination, document, TypesenseError
                missing=set(config['mapping'])|{config['id_column']}
                if missing-set(frame.columns):raise BatchError('DESTINATION_MAPPING_INVALID')
                adapter=TypesenseDestination(config['config'],config['api_key'],config.get('allowed_networks',os.environ.get('STUDIO_TYPESENSE_ALLOWED_NETWORKS','')),
                    allowed_http_endpoints=config.get('allowed_http_endpoints',os.environ.get('STUDIO_TYPESENSE_HTTP_ALLOWED_ENDPOINTS','')))
                collection=config['collection'];mode=config['mode'];schema=config['schema']
                from pyspark.sql import functions as F
                stable_ids=frame.select(F.col('`'+config['id_column'].replace('`','``')+'`').cast('string').alias('__document_id'))
                if stable_ids.filter(F.col('__document_id').isNull() | ~F.col('__document_id').rlike(r'^[A-Za-z0-9_.:-]{1,256}$')).limit(1).count():raise BatchError('DESTINATION_KEY_INVALID')
                if stable_ids.groupBy('__document_id').count().filter(F.col('count')>1).limit(1).count():raise BatchError('DESTINATION_DUPLICATE_ID')
                if mode=='full_refresh':
                    collection=collection+'_'+request['run_id'].replace('-','')
                    adapter.create_collection({**schema,'name':collection})
                stats={'records_read':sum(f.count() for f in snapshots.values()),'records_transformed':0,'records_written':0,'records_failed':0,'records_rejected':0,'records_uncertain':0,'retries':0,'errors':[]}
                batch=[];batch_bytes=0;aborted=False
                def flush():
                    try:result=adapter.write_batch(collection,batch,'upsert' if mode=='full_refresh' else mode)
                    except TypesenseError as exc:
                        stats['records_uncertain']+=len(batch)
                        code=str(exc) if re.fullmatch(r'TYPESENSE_[A-Z_]{1,80}',str(exc)) else 'TYPESENSE_IMPORT_FAILED'
                        stats['errors'].append({'code':code,'count':len(batch)});batch.clear();return False
                    stats['records_written']+=result['written'];stats['records_failed']+=result['failed'];stats['records_rejected']+=result['rejected'];stats['retries']+=result['retried']
                    stats['errors']=(stats['errors']+result['errors'])[:20];batch.clear();return True
                from pyspark.sql import functions as F
                selected=frame.select(*[F.col('`'+column.replace('`','``')+'`') for column in sorted(missing)])
                for row in selected.toLocalIterator(prefetchPartitions=False):
                    stats['records_transformed']+=1
                    try:
                        doc=document(row.asDict(recursive=True),config['mapping'],config['id_column'],schema)
                        size=len(json.dumps(doc,ensure_ascii=False,allow_nan=False,separators=(',',':')).encode())+1
                        if size>4*1024*1024:raise TypesenseError('TYPESENSE_DOCUMENT_TOO_LARGE')
                    except (TypesenseError,TypeError,ValueError):
                        stats['records_rejected']+=1
                        if not any(item['code']=='LOCAL_DOCUMENT_INVALID' for item in stats['errors']):stats['errors'].append({'code':'LOCAL_DOCUMENT_INVALID','count':1})
                        else:next(item for item in stats['errors'] if item['code']=='LOCAL_DOCUMENT_INVALID')['count']+=1
                        continue
                    if batch and batch_bytes+size>4*1024*1024:
                        if not flush():stats['records_rejected']+=1;aborted=True;break
                        batch_bytes=0
                    batch.append(doc);batch_bytes+=size
                    if len(batch)>=config['batch_size']:
                        if not flush():aborted=True;break
                        batch_bytes=0
                if batch and not aborted:flush()
                if mode=='full_refresh' and not stats['records_rejected'] and not stats['records_uncertain']:
                    try:adapter.finalize(config['alias'],collection,0)
                    except TypesenseError:
                        stats['finalize_failed']=True;stats['errors'].append({'code':'ALIAS_SWITCH_FAILED','count':1})
                receipt={'id':outputs[0]['id'],'name':outputs[0]['name'],'kind':'typesense','connection_id':config['connection_id'],
                    'collection':collection,'metrics':stats,'schema':frame.schema.jsonValue()}
                manifest = publish_receipt(root,request['run_id'],receipt)
                if progress:
                    progress(outputs[0]['id'], 'COMPLETE', {'main': stats['records_written']})
                return manifest
            return publish_outputs(root,request['run_id'],outputs,progress=progress)
    finally:
        if owned:spark.stop()


if __name__=='__main__':
    request=None
    try:
        limit=8*1024*1024
        raw=sys.stdin.buffer.readline(limit+1)
        if len(raw)>limit:raise BatchError('REQUEST_TOO_LARGE')
        request=json.loads(raw)
        if len(raw)>1_000_000 and not (isinstance(request,dict) and isinstance(request.get('sources'),list) and any(
            isinstance(source,dict) and source.get('kind') in ('sqlserver','postgresql') and 'row_access' in source
            for source in request['sources']
        )):
            raise BatchError('REQUEST_TOO_LARGE')
        result=run(request)
        json.dump({'success':True,'data':result},sys.stdout,ensure_ascii=False,allow_nan=False)
    except ValueError as exc:
        is_script=is_script_request(request)
        code=safe_script_failure(exc) if is_script else str(exc) if str(exc).startswith('BATCH_') else 'BATCH_INVALID_PLAN'
        json.dump({'success':False,'code':code,'detail':'' if is_script else getattr(exc,'detail','')[:1000]},sys.stdout);sys.exit(1)
    except Exception as exc:
        # JDBC exceptions and Spark plans may contain credentials; do not return them to callers.
        is_script=is_script_request(request)
        json.dump({'success':False,'code':safe_script_failure(exc) if is_script else 'BATCH_EXECUTION_FAILED'},sys.stdout);sys.exit(1)
