"""Synthetic end-to-end Direct and bounded STORED sources through Spark and Parquet.

Creates a disposable database, two temporary roles and a synthetic source table.
The caller supplies C1_STUDIO_MAIN_ADMIN_PASSWORD. No user source is touched.
The test bypasses the backend's local-address policy solely for this synthetic
source; the driver still checks the explicit /32 and port allowlists.
The SQL Server fixture substitutes synthetic rows only at the JDBC load.
"""
import argparse
from contextlib import ExitStack
import hashlib
import ipaddress
import json
import os
import secrets
import socket
import subprocess
import sys
import tempfile
import time
import uuid
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

import psycopg
from psycopg import sql
from psycopg.types.json import Jsonb
from cryptography.hazmat.primitives.ciphers.aead import AESGCM

from app.connectors.postgresql_adapter import bind_source
from app.connectors.sqlserver_adapter import bind_source as bind_sqlserver_source
from app.services.studio_native_pipeline_dispatcher import native_dispatcher
from app.services.studio_native_pipeline_worker_main import check_privileges
from app.services.studio_parquet_outputs import preview_output
from app.services.studio_chart_parquet import execute_parquet_chart
from app.services.studio_chart_query import parse_chart_spec
from app.services.studio_native_scheduler_worker import tick as scheduler_tick, preflight as scheduler_preflight
from tests.test_studio_pipelines import document

ROOT=Path(__file__).resolve().parents[2]
sys.path.insert(0,str(ROOT/'scripts'))
from c1_studio_native_worker_provision import create_worker, scram_verifier
SUFFIX=uuid.uuid4().hex
DATABASE='c1_direct_test_'+SUFFIX
WORKER='c1_worker_test_'+SUFFIX
SOURCE='c1_source_test_'+SUFFIX
worker_password=secrets.token_urlsafe(32)
source_password=secrets.token_urlsafe(32)
admin_options=dict(host='127.0.0.1',port=5433,user='postgres',password=os.environ['C1_STUDIO_MAIN_ADMIN_PASSWORD'],connect_timeout=6)

SQLSERVER_FIXTURE_DRIVER = """
import json
import sys
from unittest.mock import patch

sys.path.insert(0,sys.argv[1])
from pyspark.sql import SparkSession
from pyspark.sql.readwriter import DataFrameReader
from run_batch import run

request=json.load(sys.stdin)
spark=SparkSession.builder.master('local[2]').appName('Synthetic SQL Server publication') \
    .config('spark.ui.enabled','false').getOrCreate()
original_option=DataFrameReader.option
options={}

def option(reader,key,value):
    if key in ('dbtable','driver'):
        options[key]=value
    return original_option(reader,key,value)

def load(reader,*args,**kwargs):
    assert options=={'dbtable':'(SELECT TOP (1) * FROM [dbo].[synthetic_source]) AS ca_saved_source',
                     'driver':'com.microsoft.sqlserver.jdbc.SQLServerDriver'}
    return spark.createDataFrame([('synthetic-one',)],['A'])

try:
    with patch.object(DataFrameReader,'option',option),patch.object(DataFrameReader,'load',load):
        run(request,spark)
finally:
    spark.stop()
print(json.dumps({'success':True}))
"""


def run(pdp=False, stored=False, bounded=False, bounded_sqlserver=False):
    bounded = bounded or bounded_sqlserver
    stored = stored or bounded
    dialect = 'sqlserver' if bounded_sqlserver else 'postgresql'
    host=subprocess.check_output(['ipconfig','getifaddr','en0'],text=True,timeout=5).strip()
    ip=ipaddress.ip_address(host)
    if not ip.is_private or ip.is_loopback or ip.version!=4:
        raise RuntimeError('SYNTHETIC_SOURCE_IP_UNAVAILABLE')
    created=False
    all_rows=['synthetic-one','synthetic-two']
    if pdp:
        all_rows.extend(['Synthetic-one','synthetic-one '])
    if bounded:
        all_rows=['synthetic-one']*3
    expected_rows=['synthetic-one'] if pdp or bounded else all_rows
    try:
        with psycopg.connect(dbname='postgres',autocommit=True,**admin_options) as conn:
            conn.execute(sql.SQL('CREATE DATABASE {}').format(sql.Identifier(DATABASE)))
            created=True
        with psycopg.connect(dbname=DATABASE,**admin_options) as conn:
            conn.execute('''
                CREATE SCHEMA ca_studio; CREATE SCHEMA ca_studio_preview; CREATE SCHEMA ca_identity;
                CREATE EXTENSION pgcrypto WITH SCHEMA public;
                CREATE TABLE ca_studio_preview.signing_secret(singleton smallint PRIMARY KEY,secret bytea);
                INSERT INTO ca_studio_preview.signing_secret VALUES (1,convert_to(repeat('x',32),'UTF8'));
                CREATE TABLE ca_identity.user_account(user_id uuid PRIMARY KEY,is_active boolean,is_locked boolean);
                CREATE TABLE ca_identity.user_group(group_id uuid PRIMARY KEY,is_active boolean);
                CREATE TABLE ca_identity.user_group_member(user_id uuid,group_id uuid);
                CREATE TABLE ca_identity.group_menu_access(group_id uuid,menu_id uuid,can_view boolean);
                CREATE TABLE ca_identity.menu(menu_id uuid,menu_code text,is_active boolean);
                CREATE TABLE ca_studio.object_catalog(object_type text,object_id uuid,object_status text,current_version integer);
                CREATE TABLE ca_studio.object_owner(object_type text,object_id uuid,owner_user_id uuid);
                CREATE TABLE ca_studio.object_share(object_type text,object_id uuid,principal_type text,principal_id uuid,access_role text);
                CREATE TABLE ca_studio.object_admin_group(group_id uuid);
                CREATE TABLE ca_studio.object_document(object_type varchar(16),object_id uuid,version integer,document jsonb,
                    PRIMARY KEY(object_type,object_id,version));
                CREATE TABLE ca_studio.connection_metadata(connection_id uuid,connector_type text,server_host text,server_port integer,
                    database_name text,login_username text,encrypt_transport boolean,trust_server_certificate boolean,
                    connection_timeout_seconds integer,is_active boolean,credential_state text);
                CREATE TABLE ca_studio.connection_vault(connection_id uuid,key_version integer,nonce bytea,ciphertext bytea);
                CREATE TABLE ca_studio.dataset_source_binding(dataset_id uuid PRIMARY KEY,source_document_version integer,connection_id uuid,
                    access_mode text,source_kind text,source_schema text,source_name text,source_type text);
                CREATE TABLE ca_studio.row_access_policy(dataset_id uuid PRIMARY KEY,enabled boolean,version integer,policy jsonb);
                CREATE TABLE ca_studio.scheduler_state(schedule_id uuid PRIMARY KEY,target_type text,target_id uuid,
                    schedule_definition jsonb,enabled boolean,next_fire_at timestamptz,last_fire_at timestamptz);
                CREATE TABLE ca_studio.change_audit(actor_user_id uuid,action text,object_type text,object_id uuid,result_code text);
                CREATE TABLE ca_studio.job_run(run_id uuid PRIMARY KEY,object_type varchar(16) NOT NULL,object_id uuid NOT NULL,
                    requested_by uuid NOT NULL,run_status varchar(20) NOT NULL,request_id uuid,result_manifest jsonb,
                    submitted_at timestamptz NOT NULL DEFAULT now(),started_at timestamptz,finished_at timestamptz);
                CREATE TABLE public.synthetic_source("A" text NOT NULL);
            ''')
            for row in all_rows:
                conn.execute('INSERT INTO public.synthetic_source VALUES (%s)', (row,))
            for name in ('050_c1_native_pipeline_job_queue.sql','054_c1_pipeline_worker_authorize.sql',
                         '057_c1_native_pipeline_source_authorize.sql','058_c1_native_pipeline_source_target.sql',
                         '059_c1_pipeline_direct_readiness.sql','062_c1_pipeline_direct_worker_authorize.sql',
                         '065_c1_native_schedule_next_fire.sql','066_c1_native_schedule_dispatch.sql',
                         '079_c1_native_pipeline_pdp.sql','082_c1_native_stored_ingest.sql',
                         '084_c1_native_stored_schedule.sql'):
                conn.execute((ROOT/'voice-auth-backend/migrations'/name).read_text())
            if bounded:
                conn.execute("""CREATE TABLE ca_studio.dataset_query_definition(dataset_id uuid PRIMARY KEY,dialect text,query_text text);
                    CREATE TABLE ca_studio.beam_verified_object(object_type text,object_id uuid,catalog_version integer,source_payload jsonb)""")
                migration=(ROOT/'voice-auth-backend/migrations/087_c1_native_bounded_saved_query.sql').read_text()
                conn.execute(migration.split('CREATE OR REPLACE VIEW',1)[0])
            create_worker(conn,WORKER,worker_password,DATABASE)
            conn.execute(sql.SQL('GRANT EXECUTE ON FUNCTION ca_studio.c1_pipeline_direct_source(uuid,uuid,bigint,uuid) TO {}').format(sql.Identifier(WORKER)))
            conn.execute(sql.SQL('GRANT EXECUTE ON FUNCTION ca_studio.c1_pipeline_direct_source_target(uuid,uuid,bigint,uuid,integer,integer) TO {}').format(sql.Identifier(WORKER)))
            for signature in ('c1_pipeline_claim(uuid,integer,boolean)', 'c1_pipeline_claim_recovery(uuid,integer,boolean)'):
                conn.execute(sql.SQL('GRANT EXECUTE ON FUNCTION ca_studio.' + signature + ' TO {}').format(sql.Identifier(WORKER)))
            conn.execute(sql.SQL('GRANT EXECUTE ON FUNCTION ca_studio.c1_native_schedule_tick() TO {}').format(sql.Identifier(WORKER)))
            conn.execute(sql.SQL('CREATE ROLE {} LOGIN NOINHERIT PASSWORD {}').format(sql.Identifier(SOURCE),sql.Literal(scram_verifier(source_password))))
            conn.execute(sql.SQL('GRANT CONNECT ON DATABASE {} TO {}').format(sql.Identifier(DATABASE),sql.Identifier(SOURCE)))
            conn.execute(sql.SQL('GRANT USAGE ON SCHEMA public TO {}').format(sql.Identifier(SOURCE)))
            conn.execute(sql.SQL('GRANT SELECT ON public.synthetic_source TO {}').format(sql.Identifier(SOURCE)))
            actor,pipeline,worker_id,group,menu,dataset,connection,schedule=(uuid.uuid4() for _ in range(8))
            conn.execute('INSERT INTO ca_identity.user_account VALUES (%s,true,false)',(actor,))
            conn.execute('INSERT INTO ca_identity.user_group VALUES (%s,true)',(group,))
            conn.execute('INSERT INTO ca_identity.user_group_member VALUES (%s,%s)',(actor,group))
            conn.execute("INSERT INTO ca_identity.menu VALUES (%s,'DATA_STUDIO',true)",(menu,))
            conn.execute('INSERT INTO ca_identity.group_menu_access VALUES (%s,%s,true)',(group,menu))
            conn.execute("INSERT INTO ca_studio.object_catalog VALUES ('PIPELINE',%s,'NATIVE_DRAFT',1),('DATASET',%s,'NATIVE_DIRECT_DATASET',1),('CONNECTION',%s,'NATIVE_CONNECTION',1),('SCHEDULE',%s,'NATIVE_SCHEDULE',1)",(pipeline,dataset,connection,schedule))
            for kind,oid in (('PIPELINE',pipeline),('DATASET',dataset),('CONNECTION',connection),('SCHEDULE',schedule)):
                conn.execute('INSERT INTO ca_studio.object_owner VALUES (%s,%s,%s)',(kind,oid,actor))
            doc=document()
            doc['nodes'][0]['data']={'label':'Input Dataset','datasetId':str(dataset)}
            doc['graph']['sources'][0]={'id':'fixed','kind':'dataset','dataset_id':str(dataset)}
            conn.execute("INSERT INTO ca_studio.object_document VALUES ('PIPELINE',%s,1,%s)",
                         (pipeline,Jsonb({'source':'POSTGRES_NATIVE','definition_state':'NATIVE_EXECUTABLE','definition':doc})))
            conn.execute("""INSERT INTO ca_studio.connection_metadata
                VALUES (%s,%s,%s,%s,%s,%s,false,false,10,true,'READY')""",
                (connection,dialect,host,1433 if bounded_sqlserver else 5433,DATABASE,SOURCE))
            key,nonce=secrets.token_bytes(32),secrets.token_bytes(12)
            ciphertext=AESGCM(key).encrypt(nonce,source_password.encode(),f'coreanalytics-studio-native-connections-v2:{connection}'.encode())
            conn.execute('INSERT INTO ca_studio.connection_vault VALUES (%s,2,%s,%s)',(connection,nonce,ciphertext))
            conn.execute("INSERT INTO ca_studio.dataset_source_binding VALUES (%s,1,%s,'DIRECT','RELATION','public','synthetic_source','BASE TABLE')",(dataset,connection))
            if pdp:
                policy={'format':'NATIVE_DIRECT_V1','column':'A',
                        'grants':[{'principal_type':'USER','principal_id':str(actor),'values':expected_rows}]}
                conn.execute('INSERT INTO ca_studio.row_access_policy VALUES (%s,true,1,%s)', (dataset,Jsonb(policy)))
            conn.execute("INSERT INTO ca_studio.scheduler_state VALUES (%s,'PIPELINE',%s,%s,true,clock_timestamp()-interval '1 minute',NULL)",
                         (schedule,pipeline,Jsonb({'frequency':'INTERVAL','interval_minutes':5,'pipeline_version':1})))
            if stored:
                doc['nodes'][1]['id'] = 'output'
                doc['edges'][0]['target'] = 'output'
                doc['graph']['outputs'][0]['id'] = 'output'
                conn.execute("UPDATE ca_studio.object_catalog SET object_status='NATIVE_STORED_DATASET' WHERE object_id=%s", (dataset,))
                conn.execute("UPDATE ca_studio.dataset_source_binding SET access_mode='STORED' WHERE dataset_id=%s", (dataset,))
                native_doc={'source':'POSTGRES_NATIVE','definition_state':'NATIVE_STORED_INGEST','definition':doc}
                if bounded:
                    from app.services.studio_bounded_source_query import parse_bounded_query
                    query='SELECT TOP (1) * FROM dbo.synthetic_source' if bounded_sqlserver else 'SELECT * FROM synthetic_source LIMIT 1'
                    plan=parse_bounded_query(query,dialect)
                    digest=hashlib.sha256(query.encode()).hexdigest()
                    native_doc.update(bounded_query=plan,query_text_digest=digest)
                    conn.execute("UPDATE ca_studio.object_catalog SET current_version=2 WHERE object_id=%s",(dataset,))
                    conn.execute("""UPDATE ca_studio.dataset_source_binding SET source_document_version=2,source_kind='QUERY',
                        source_schema=NULL,source_name=NULL,source_type=NULL WHERE dataset_id=%s""",(dataset,))
                    conn.execute("INSERT INTO ca_studio.dataset_query_definition VALUES (%s,%s,%s)",(dataset,dialect,query))
                    conn.execute("INSERT INTO ca_studio.beam_verified_object VALUES ('DATASET',%s,1,%s)",(dataset,Jsonb({
                        'bounded_query':plan,'query_text_digest':digest,'access':{'owner':str(actor),'shares':[]},
                        'pdp':{'active':False}})))
                conn.execute("INSERT INTO ca_studio.object_document VALUES ('DATASET',%s,%s,%s)",
                    (dataset,2 if bounded else 1,Jsonb(native_doc)))
                conn.execute("""UPDATE ca_studio.scheduler_state SET target_type='DATASET',target_id=%s,schedule_definition=%s
                    WHERE schedule_id=%s""", (dataset,Jsonb({'target_type':'STORED','frequency':'INTERVAL','interval_minutes':5,'pipeline_version':None}),schedule))
        def worker_connection():
            return psycopg.connect(host='127.0.0.1',port=5433,dbname=DATABASE,user=WORKER,password=worker_password,connect_timeout=6)
        with worker_connection() as conn:
            check_privileges(conn,expected_database=DATABASE,expected_role=WORKER,direct_sources=True)
        # Production preflight pins database and role names. This synthetic test
        # verifies the scheduler grant and table isolation using the temporary role.
        with patch('app.services.studio_native_scheduler_worker.check_privileges',
                   side_effect=lambda conn:check_privileges(conn,expected_database=DATABASE,expected_role=WORKER)):
            scheduler_preflight(worker_connection)
        event=scheduler_tick(worker_connection)
        assert event['has_event'] and event['result']=='QUEUED'
        run_id=uuid.UUID(event['run_id'])
        assert scheduler_tick(worker_connection)['has_event'] is False
        def source_connect(_=None):
            return psycopg.connect(host=host,port=5433,dbname=DATABASE,user=SOURCE,password=source_password,
                                   connect_timeout=5,options='-c default_transaction_read_only=on')
        with source_connect() as conn:
            assert conn.execute('SELECT count(*) FROM public.synthetic_source').fetchone()[0]==len(all_rows)
        with tempfile.TemporaryDirectory(prefix='c1-direct-spark-') as directory:
            key_file=Path(directory)/'key'
            key_file.write_text(key.hex()+'\n');key_file.chmod(0o600)
            storage=Path(directory)/'output';storage.mkdir()
            env={'STUDIO_BATCH_DRIVER_MODE':'local','STUDIO_BATCH_LOCAL_PYTHON':str(ROOT/'data-studio-worker/.venv/bin/python'),
                 'STUDIO_BATCH_LOCAL_SCRIPT':str(ROOT/'data-studio-worker/run_batch.py'),'STUDIO_SPARK_MASTER':'local[2]',
                 'STUDIO_BATCH_STORAGE_ROOT':str(storage),'JAVA_HOME':'/opt/homebrew/opt/openjdk@17',
                 'C1_STUDIO_CONNECTION_VAULT_KEY_FILE':str(key_file),'STUDIO_SQL_ALLOW_PRIVATE':'true',
                 'STUDIO_SQL_ALLOWED_NETWORKS':f'{host}/32','STUDIO_POSTGRESQL_ALLOWED_PORTS':'5433',
                 'STUDIO_POSTGRESQL_JDBC_JAR':str(ROOT/'data-studio-worker/drivers/postgresql-42.7.14.jar')}
            connector=SimpleNamespace(validate_target=lambda target:(host,host),
                bind_source=bind_sqlserver_source if bounded_sqlserver else bind_source)
            dispatcher=native_dispatcher(worker_connection,storage,direct_sources=True,timeout=120,heartbeat_seconds=1)
            dispatcher.worker_id=str(worker_id)
            with ExitStack() as stack:
                stack.enter_context(patch.dict(os.environ,env))
                stack.enter_context(patch('app.services.studio_batch_bindings.resolve',return_value=connector))
                stack.enter_context(patch('app.connectors.postgresql_adapter._connect',side_effect=source_connect))
                if bounded_sqlserver:
                    def fixture_relation(target, plan, source_dialect):
                        assert source_dialect=='sqlserver' and plan['dialect']==source_dialect
                        assert (plan['schema'],plan['table'],plan['row_limit'])==('dbo','synthetic_source',1)
                        return {'source_schema':plan['schema'],'source_name':plan['table']}
                    stack.enter_context(patch('app.services.studio_bounded_source_query.resolve_bounded_relation',
                                              side_effect=fixture_relation))
                    dispatcher.command=[env['STUDIO_BATCH_LOCAL_PYTHON'],'-c',SQLSERVER_FIXTURE_DRIVER,str(ROOT/'data-studio-worker')]
                assert dispatcher.once()
            with psycopg.connect(dbname=DATABASE,**admin_options) as conn:
                status,manifest,error=conn.execute('SELECT run_status,result_manifest,error_code FROM ca_studio.job_run WHERE run_id=%s',(run_id,)).fetchone()
                assert status=='SUCCEEDED' and manifest['outputs'][0]['row_count']==len(expected_rows), (status,error)
                assert conn.execute('SELECT protected FROM ca_studio.pipeline_source_snapshot WHERE run_id=%s',(run_id,)).fetchone()==(pdp,)
                output_id,node_id,output_name,row_count,schema=conn.execute(
                    'SELECT output_version_id,output_node_id,output_name,row_count,schema_json FROM ca_studio.pipeline_output WHERE run_id=%s',(run_id,)).fetchone()
            subprocess.run([str(ROOT/'data-studio-worker/.venv/bin/python'),'-c',
                "import json,pyarrow.parquet as p,sys; t=p.read_table(sys.argv[1]); assert sorted(t.column('A').to_pylist()) == json.loads(sys.argv[2])",
                str(storage/str(run_id)/'output-0'),json.dumps(expected_rows)],check=True,timeout=30)
            token_file=Path(directory)/'reader-token'
            token_file.write_text(secrets.token_hex(32));token_file.chmod(0o600)
            with socket.socket() as sock:
                sock.bind(('127.0.0.1',0));port=sock.getsockname()[1]
            reader_env={'PATH':os.defpath,'STUDIO_BATCH_STORAGE_ROOT':str(storage),
                        'STUDIO_PARQUET_READER_TOKEN_FILE':str(token_file),'STUDIO_LOCAL_READER_PORT':str(port)}
            reader=subprocess.Popen([str(ROOT/'data-studio-worker/.venv/bin/python'),'-u','dev_server.py'],
                cwd=ROOT/'data-studio-worker/reader',env=reader_env,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL)
            class AuthorizedStore:
                def __init__(self): self.reads=0
                def output(self,owner,oid):
                    assert owner==str(actor) and oid==str(output_id)
                    self.reads+=1
                    return {'output_version_id':str(output_id),'run_id':str(run_id),'output_node_id':node_id,
                            'output_name':output_name,'row_count':row_count,'schema_json':json.dumps(schema)}
            store=AuthorizedStore()
            try:
                for _ in range(100):
                    try:
                        with socket.create_connection(('127.0.0.1',port),timeout=.2):break
                    except OSError:
                        if reader.poll() is not None:raise RuntimeError('SYNTHETIC_READER_FAILED')
                        time.sleep(.1)
                else:raise RuntimeError('SYNTHETIC_READER_TIMEOUT')
                with patch.dict(os.environ,{'STUDIO_PARQUET_READER_URL':f'http://127.0.0.1:{port}',
                                            'STUDIO_PARQUET_READER_TOKEN_FILE':str(token_file),
                                            'C1_STUDIO_NATIVE_CHART_QUERY':'YES_LOCAL_ONLY',
                                            'C1_STUDIO_NATIVE_PIPELINE_DRAFTS':'YES_LOCAL_ONLY',
                                            'C1_STUDIO_NATIVE_PIPELINE_DIRECT':'YES_LOCAL_ONLY',
                                            'C1_STUDIO_CONNECTION_VAULT_KEY_FILE':str(key_file)}):
                    if stored:
                        from app.services import studio_native_stored

                        def read_snapshot(requested_actor, action, dataset_id):
                            assert requested_actor==str(actor) and action=='SNAPSHOT' and dataset_id==str(dataset)
                            with psycopg.connect(dbname=DATABASE,**admin_options) as conn:
                                record = conn.execute('SELECT ca_studio.c1_native_stored_snapshot(%s)', (dataset,)).fetchone()[0]
                            return {'success':True,'data':record}

                        from flask import Flask
                        from app.routes import c1_studio_native_chart_query_api as chart_api
                        app = Flask(__name__)
                        app.register_blueprint(chart_api.native_chart_query_bp)
                        client = app.test_client()
                        spec = {'dataset_id':str(dataset),'dataset_kind':'STORED','dimension':'A',
                                'aggregation':'count','chart_type':'bar','sort':'dimension_asc','limit':10}
                        with patch.object(studio_native_stored,'call',side_effect=read_snapshot) as call, \
                             patch.object(chart_api,'_principal',return_value=str(actor)),patch.object(chart_api,'_mutating'):
                            page=studio_native_stored.preview(str(actor),str(dataset),1)
                            assert call.call_count==2 and sorted(row[0] for row in page['rows'])==expected_rows
                            columns=client.get(f'/api/studio/native-chart-query/datasets/{dataset}/columns?kind=STORED')
                            result=client.post('/api/studio/native-chart-query',json=spec)
                            assert columns.status_code==200 and columns.json['data']['columns'][0]['name']=='A'
                            assert result.status_code==200, result.json
                            assert [(row['dimension'],row['value']) for row in result.json['data']['rows']]==[(row,1) for row in expected_rows]
                        kind='bounded query' if bounded else 'table'
                        source='SQL Server JDBC fixture' if bounded_sqlserver else 'PostgreSQL source'
                        print(f'PASS isolated {source}: STORED {kind}, schedule, Spark, Parquet, preview, and chart query')
                        return
                    page=preview_output(str(actor),str(output_id),1,store=store,recheck=True)
                    spec=parse_chart_spec({'dataset_id':str(output_id),'dataset_kind':'PARQUET','dimension':'A',
                        'measure':'','series':'','aggregation':'count','chart_type':'bar','filters':[],
                        'sort':'dimension_asc','limit':10})
                    chart=execute_parquet_chart(str(actor),{},spec,store=store,recheck=True)
                    from flask import Flask
                    from app.routes import c1_studio_native_chart_query_api as chart_api
                    from app.routes import c1_studio_native_pipeline_draft_api as pipeline_api
                    app=Flask(__name__);app.register_blueprint(chart_api.native_chart_query_bp)
                    app.register_blueprint(pipeline_api.pipeline_drafts_bp)
                    client=app.test_client()
                    with patch.object(chart_api,'_principal',return_value=str(actor)),patch.object(chart_api,'_mutating'), \
                         patch.object(chart_api,'NativePipelineOutputs',return_value=store):
                        response=client.post('/api/studio/native-chart-query',json=spec)
                        schema_response=client.get(f'/api/studio/native-chart-query/datasets/{output_id}/columns?kind=PARQUET')
                    assert response.status_code==200 and len(response.json['data']['rows'])==len(expected_rows)
                    assert schema_response.status_code==200 and any(field['name']=='A' for field in schema_response.json['data']['columns'])
                    direct_spec={**spec,'dataset_id':str(dataset),'dataset_kind':'DIRECT'}
                    source={'dataset_id':str(dataset),'schema':'public','name':'synthetic_source','type':'BASE TABLE'}
                    target={'success':True,'version':1,'target':{'connector_type':'postgresql','server_host':host,
                        'server_port':5433,'database_name':DATABASE,'login_username':SOURCE,'encrypt_transport':False,
                        'trust_server_certificate':False,'connection_timeout_seconds':10},'nonce_hex':nonce.hex(),'ciphertext_hex':ciphertext.hex()}
                    context={**target,'connection_id':str(connection),'source':source,
                             'restriction': {'protected':True,'column':'A','values':expected_rows}
                             if pdp else {'protected':False}}
                    with patch.object(chart_api,'_principal',return_value=str(actor)),patch.object(chart_api,'_mutating'), \
                         patch.object(chart_api,'sql_dataset_context',return_value=context), \
                         patch.object(chart_api,'recheck_sql_dataset'), \
                         patch('app.services.studio_chart_postgresql._connect',side_effect=source_connect):
                        response=client.post('/api/studio/native-chart-query',json=direct_spec)
                    assert response.status_code==200 and len(response.json['data']['rows'])==len(expected_rows)
                    with patch.object(chart_api,'_principal',return_value=str(actor)), \
                         patch.object(chart_api,'sql_dataset_context',return_value=context), \
                         patch.object(chart_api,'recheck_sql_dataset'), \
                         patch('app.connectors.postgresql_adapter._connect',side_effect=source_connect):
                        schema_response=client.get(f'/api/studio/native-chart-query/datasets/{dataset}/columns?kind=DIRECT')
                    assert schema_response.status_code==200 and any(field['name']=='A' for field in schema_response.json['data']['columns'])
                    sample_graph = {
                        'sources':[{'id':'input','kind':'dataset','dataset_id':str(dataset)}],
                        'nodes':[],
                        'outputs':[{'id':'output','name':'Sample','input':{'node':'input','port':'main'}}],
                    }
                    with patch.object(pipeline_api,'_principal',return_value=str(actor)),patch.object(pipeline_api,'_mutating'), \
                         patch.object(pipeline_api,'sql_dataset_context',return_value=context), \
                         patch.object(pipeline_api,'recheck_sql_dataset'), \
                         patch('app.connectors.postgresql_adapter._connect',side_effect=source_connect):
                        sample_response=client.post('/api/studio/native-pipeline-drafts/sample-preview',json=sample_graph)
                    assert sample_response.status_code==200, sample_response.json.get('code')
                    assert sorted(sample_response.json['data']['outputs'][0]['rows'])==[[row] for row in expected_rows]
                assert sorted(row[0] for row in page['rows'])==expected_rows
                assert [(row['dimension'],row['value']) for row in chart['rows']]==[(row,1) for row in expected_rows]
                assert chart['is_sample'] is False and store.reads==9
            finally:
                reader.terminate()
                try:reader.wait(timeout=5)
                except subprocess.TimeoutExpired:reader.kill();reader.wait(timeout=5)
        print(f'PASS isolated scheduler, PostgreSQL source, Spark preview and batch, Parquet and charts (PDP={pdp})')
    finally:
        if created:
            with psycopg.connect(dbname='postgres',autocommit=True,**admin_options) as conn:
                conn.execute(sql.SQL('DROP DATABASE {}').format(sql.Identifier(DATABASE)))
                conn.execute(sql.SQL('DROP ROLE IF EXISTS {}').format(sql.Identifier(WORKER)))
                conn.execute(sql.SQL('DROP ROLE IF EXISTS {}').format(sql.Identifier(SOURCE)))


if __name__=='__main__':
    parser=argparse.ArgumentParser(description=__doc__)
    modes=parser.add_mutually_exclusive_group()
    modes.add_argument('--pdp',action='store_true')
    modes.add_argument('--stored',action='store_true')
    modes.add_argument('--bounded',action='store_true')
    modes.add_argument('--bounded-sqlserver',action='store_true')
    modes.add_argument('--bounded-both',action='store_true')
    args=parser.parse_args()
    if args.bounded_both:
        run(bounded=True)
        run(bounded_sqlserver=True)
    else:
        run(args.pdp,args.stored,args.bounded,args.bounded_sqlserver)
