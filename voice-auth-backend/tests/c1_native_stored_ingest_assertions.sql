CREATE FUNCTION public.test_stored_dataset(actor uuid,dataset uuid,command jsonb)
RETURNS jsonb LANGUAGE plpgsql AS $test$
DECLARE
    epoch bigint := extract(epoch FROM clock_timestamp())::bigint;
    nonce uuid := gen_random_uuid();
    payload text := command::text;
    signature text;
BEGIN
    signature := encode(public.hmac(convert_to('studio-native-stored-v1|'||actor||'|DATASET|'||
        coalesce(dataset::text,'*')||'|'||epoch||'|'||nonce||'|'||payload,'UTF8'),
        convert_to(repeat('x',32),'UTF8'),'sha256'),'hex');
    RETURN ca_studio.c1_native_stored_dataset(actor,dataset,epoch,nonce,payload,signature);
END
$test$;

UPDATE ca_studio.connection_metadata SET is_active=true,credential_state='READY'
WHERE connection_id='00000000-0000-0000-0000-000000000060';

SELECT set_config('test.connection_version',current_version::text,false) FROM ca_studio.object_catalog
WHERE object_type='CONNECTION' AND object_id='00000000-0000-0000-0000-000000000060';
SET SESSION AUTHORIZATION coreanalytics_app;
DO $test$
DECLARE
    actor uuid := '00000000-0000-0000-0000-000000000001';
    outsider uuid := '00000000-0000-0000-0000-000000000002';
    dataset uuid := '00000000-0000-0000-0000-0000000000d8';
    connection uuid := '00000000-0000-0000-0000-000000000060';
    connection_version integer;
    command jsonb;
    result jsonb;
    run text;
BEGIN
    ASSERT NOT has_function_privilege(current_user,'ca_studio.c1_native_stored_snapshot(uuid)','EXECUTE');
    ASSERT NOT has_function_privilege(current_user,'ca_studio.c1_pipeline_claim(uuid,integer,boolean)','EXECUTE');
    connection_version := current_setting('test.connection_version')::integer;
    command := jsonb_build_object('action','CREATE','connection_id',connection,
        'connection_version',coalesce(connection_version,1),'dataset_name','Stored relation fixture',
        'source_schema','public','source_name','fixture','source_type','BASE TABLE');
    result := public.test_stored_dataset(actor,dataset,command);
    ASSERT result#>>'{data,dataset_id}'=dataset::text,result::text;
    ASSERT public.test_stored_dataset(actor,dataset,'{"action":"SNAPSHOT"}')->>'code'='STORED_SNAPSHOT_NOT_READY';
    command := '{"action":"REFRESH","request_id":"00000000-0000-0000-0000-0000000000e8"}';
    ASSERT public.test_stored_dataset(outsider,dataset,command)->>'code'='NATIVE_DATASET_ACCESS_DENIED';
    result := public.test_stored_dataset(actor,dataset,command);
    ASSERT result#>>'{data,run_status}'='QUEUED',result::text;
    run := result#>>'{data,run_id}';
    ASSERT public.test_stored_dataset(actor,dataset,command)#>>'{data,run_id}'=run;
    ASSERT public.test_stored_dataset(actor,dataset,'{"action":"REFRESH","request_id":"00000000-0000-0000-0000-0000000000e9"}')
        #>>'{data,run_id}'=run;
    ASSERT public.test_stored_dataset(actor,NULL,'{"action":"LIST"}')->'data'
        @> '[{"dataset_id":"00000000-0000-0000-0000-0000000000d8","storage_status":"NOT_READY","refresh_status":"QUEUED"}]';
END
$test$;
RESET SESSION AUTHORIZATION;

DO $test$
DECLARE
    dataset uuid := '00000000-0000-0000-0000-0000000000d8';
    worker uuid := gen_random_uuid();
    run uuid;
    lease bigint;
    manifest jsonb;
    bound jsonb;
BEGIN
    SELECT run_id INTO STRICT run FROM ca_studio.job_run WHERE object_type='DATASET' AND object_id=dataset;
    UPDATE ca_studio.job_run SET submitted_at='2001-01-01 00:00:00+00' WHERE run_id=run;
    ASSERT NOT EXISTS (SELECT 1 FROM ca_studio.c1_pipeline_claim(worker,60) j WHERE j.run_id=run);
    SELECT j.lease_generation INTO STRICT lease FROM ca_studio.c1_pipeline_claim(worker,60,true) j WHERE j.run_id=run;
    ASSERT ca_studio.c1_pipeline_execution_authorize(run,worker,lease);
    ASSERT ca_studio.c1_pipeline_leased_document(run,worker,lease)#>>'{graph,sources,0,dataset_id}'=dataset::text;
    ASSERT ca_studio.c1_pipeline_direct_source(run,worker,lease,gen_random_uuid())->>'success'='false';
    bound := ca_studio.c1_pipeline_direct_source(run,worker,lease,dataset);
    ASSERT bound#>>'{data,access_mode}'='STORED' AND bound#>>'{data,row_policy_enabled}'='false';
    manifest := jsonb_build_object('outputs',jsonb_build_array(jsonb_build_object(
        'id','output','name','Stored relation fixture','path',run||'/output-0','row_count',1,
        'schema','{"type":"struct","fields":[]}'::jsonb)));
    ASSERT ca_studio.c1_pipeline_complete(run,worker,lease,'SUCCEEDED',manifest,NULL)='SUCCEEDED';
    ASSERT ca_studio.c1_native_stored_snapshot(dataset)->>'run_id'=run::text;
    INSERT INTO ca_studio.job_run(run_id,object_type,object_id,requested_by,run_status,pipeline_version,finished_at)
    VALUES(gen_random_uuid(),'DATASET',dataset,'00000000-0000-0000-0000-000000000001','FAILED',1,clock_timestamp());
    ASSERT ca_studio.c1_native_stored_snapshot(dataset)->>'run_id'=run::text;
END
$test$;

SET SESSION AUTHORIZATION coreanalytics_app;
DO $test$
DECLARE
    actor uuid := '00000000-0000-0000-0000-000000000001';
    outsider uuid := '00000000-0000-0000-0000-000000000002';
    dataset uuid := '00000000-0000-0000-0000-0000000000d8';
BEGIN
    ASSERT public.test_stored_dataset(actor,dataset,'{"action":"SNAPSHOT"}')#>>'{data,row_count}'='1';
    ASSERT public.test_stored_dataset(outsider,dataset,'{"action":"SNAPSHOT"}')->>'code'='NATIVE_DATASET_ACCESS_DENIED';
    ASSERT public.test_chart_draft(actor,gen_random_uuid(),jsonb_build_object('action','CREATE','name','Native STORED chart',
        'config',jsonb_build_object('dataset_id',dataset,'dataset_kind','STORED')))->>'success'='true';
    ASSERT public.test_chart_draft(outsider,gen_random_uuid(),jsonb_build_object('action','CREATE','name','Private chart',
        'config',jsonb_build_object('dataset_id',dataset,'dataset_kind','STORED')))->>'success'='false';
    ASSERT public.test_stored_dataset(actor,NULL,'{"action":"LIST"}')->'data'
        @> '[{"dataset_id":"00000000-0000-0000-0000-0000000000d8","storage_status":"READY","refresh_status":"FAILED"}]';
END
$test$;
RESET SESSION AUTHORIZATION;

UPDATE ca_studio.object_catalog SET current_version=current_version+1
WHERE object_type='CONNECTION' AND object_id='00000000-0000-0000-0000-000000000060';
DO $test$
BEGIN
    ASSERT ca_studio.c1_native_stored_snapshot('00000000-0000-0000-0000-0000000000d8') IS NULL;
END
$test$;

SET SESSION AUTHORIZATION coreanalytics_app;
DO $test$
DECLARE
    actor uuid := '00000000-0000-0000-0000-000000000001';
    outsider uuid := '00000000-0000-0000-0000-000000000002';
    schedule uuid := '00000000-0000-0000-0000-0000000000d9';
    command jsonb := '{"action":"CREATE","definition":{
        "schedule_name":"Refresh native STORED fixture","target_type":"STORED",
        "target_id":"00000000-0000-0000-0000-0000000000d8","pipeline_version":null,
        "frequency":"INTERVAL","interval_minutes":5,"enabled":false}}';
BEGIN
    ASSERT public.test_schedule_draft(outsider,gen_random_uuid(),command)->>'success'='false';
    ASSERT public.test_schedule_draft(actor,schedule,command)->>'enabled'='false';
    ASSERT public.test_schedule_toggle(outsider,schedule,true)->>'success'='false';
    ASSERT public.test_schedule_toggle(actor,schedule,true)->>'enabled'='true';
END
$test$;
RESET SESSION AUTHORIZATION;

DO $test$
DECLARE
    dataset uuid := '00000000-0000-0000-0000-0000000000d8';
    schedule uuid := '00000000-0000-0000-0000-0000000000d9';
    event jsonb;
BEGIN
    UPDATE ca_studio.scheduler_state SET next_fire_at='2000-01-01T00:00:00Z' WHERE schedule_id=schedule;
    event := ca_studio.c1_native_schedule_tick();
    ASSERT event->>'schedule_id'=schedule::text AND event->>'result'='QUEUED',event::text;
    ASSERT (SELECT count(*) FROM ca_studio.job_run WHERE object_id=dataset AND object_type='DATASET' AND run_status='QUEUED')=1;
    UPDATE ca_studio.scheduler_state SET next_fire_at='2000-01-01T00:05:00Z' WHERE schedule_id=schedule;
    event := ca_studio.c1_native_schedule_tick();
    ASSERT event->>'result'='SKIPPED_BUSY' AND event->>'run_id' IS NULL;
    ASSERT (SELECT enabled AND next_fire_at>clock_timestamp() FROM ca_studio.scheduler_state WHERE schedule_id=schedule);
    ASSERT (SELECT count(*) FROM ca_studio.job_run WHERE object_id=dataset AND object_type='DATASET' AND run_status='QUEUED')=1;
    UPDATE ca_studio.connection_metadata SET is_active=false WHERE connection_id='00000000-0000-0000-0000-000000000060';
    UPDATE ca_studio.scheduler_state SET next_fire_at='2000-01-01T00:10:00Z' WHERE schedule_id=schedule;
    ASSERT ca_studio.c1_native_schedule_tick()->>'result'='ACCESS_REVOKED';
    ASSERT (SELECT NOT enabled AND next_fire_at IS NULL FROM ca_studio.scheduler_state WHERE schedule_id=schedule);
END
$test$;

CREATE FUNCTION public.test_stored_jobs(actor uuid, run uuid, tamper boolean DEFAULT false)
RETURNS jsonb LANGUAGE plpgsql AS $test$
DECLARE
    epoch bigint := extract(epoch FROM clock_timestamp())::bigint;
    nonce uuid := gen_random_uuid();
    signature text := encode(public.hmac(convert_to(
        'studio-stored-jobs-v1|'||actor||'|'||coalesce(run::text,'*')||'|'||epoch||'|'||nonce,
        'UTF8'),convert_to(repeat('x',32),'UTF8'),'sha256'),'hex');
BEGIN
    RETURN ca_studio.c1_native_stored_jobs(actor,run,epoch,nonce,CASE WHEN tamper THEN repeat('0',64) ELSE signature END);
END
$test$;

SELECT set_config('test.scheduled_stored_run',run_id::text,false)
FROM ca_studio.schedule_dispatch
WHERE schedule_id='00000000-0000-0000-0000-0000000000d9' AND run_id IS NOT NULL;

SET SESSION AUTHORIZATION coreanalytics_app;
DO $test$
DECLARE
    actor uuid := '00000000-0000-0000-0000-000000000001';
    outsider uuid := '00000000-0000-0000-0000-000000000002';
    run uuid := current_setting('test.scheduled_stored_run')::uuid;
    result jsonb;
BEGIN
    result := public.test_stored_jobs(actor,NULL);
    ASSERT result->>'success'='true';
    ASSERT result->'data' @> jsonb_build_array(jsonb_build_object(
        'run_id',run,'dataset_id','00000000-0000-0000-0000-0000000000d8','trigger_type','SCHEDULED'));
    ASSERT public.test_stored_jobs(actor,run)#>>'{data,0,status}'='QUEUED';
    ASSERT public.test_stored_jobs(outsider,run)->>'code'='STORED_JOB_ACCESS_DENIED';
    ASSERT public.test_stored_jobs(actor,run,true)->>'code'='STORED_JOB_ACCESS_DENIED';
    ASSERT NOT has_table_privilege(current_user,'ca_studio.job_run','SELECT');
    ASSERT NOT has_function_privilege('coreanalytics_pipeline_worker',
        'ca_studio.c1_native_stored_jobs(uuid,uuid,bigint,uuid,text)','EXECUTE');
END
$test$;
RESET SESSION AUTHORIZATION;
