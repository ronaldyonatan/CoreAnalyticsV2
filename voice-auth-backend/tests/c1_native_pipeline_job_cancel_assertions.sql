CREATE FUNCTION public.test_pipeline_cancel(actor uuid, rid uuid, tamper boolean DEFAULT false)
RETURNS jsonb LANGUAGE plpgsql AS $test$
DECLARE epoch bigint := extract(epoch FROM clock_timestamp())::bigint; nonce uuid := gen_random_uuid(); sig text;
BEGIN
    sig:=encode(public.hmac(convert_to('studio-pipeline-cancel-v1|'||actor||'|'||rid||'|'||epoch||'|'||nonce,'UTF8'),
        convert_to(repeat('x',32),'UTF8'),'sha256'),'hex');
    RETURN ca_studio.c1_native_pipeline_cancel(actor,rid,epoch,nonce,CASE WHEN tamper THEN repeat('0',64) ELSE sig END);
END
$test$;
SET SESSION AUTHORIZATION coreanalytics_app;
DO $test$
DECLARE
    actor uuid := '00000000-0000-0000-0000-000000000001';
    outsider uuid := '00000000-0000-0000-0000-000000000002';
    pipeline uuid := '00000000-0000-0000-0000-000000000080';
    rid uuid;
BEGIN
    rid:=(public.test_pipeline_submit(actor,pipeline,2,gen_random_uuid())->>'run_id')::uuid;
    ASSERT rid IS NOT NULL;
    ASSERT public.test_pipeline_cancel(outsider,rid)->>'success'='false';
    ASSERT public.test_pipeline_cancel(actor,rid,true)->>'success'='false';
    ASSERT public.test_pipeline_cancel(actor,gen_random_uuid())->>'success'='false';
    ASSERT public.test_pipeline_cancel(actor,rid)->>'status'='CANCELLED';
    ASSERT public.test_pipeline_cancel(actor,rid)->>'code'='PIPELINE_CANCEL_UNAVAILABLE';
    ASSERT NOT has_function_privilege(current_user,'ca_studio.c1_pipeline_cancel(uuid)','EXECUTE');
END
$test$;
RESET SESSION AUTHORIZATION;

INSERT INTO ca_studio.job_run(run_id,object_type,object_id,requested_by,run_status,pipeline_version,
    worker_id,lease_generation,lease_expires_at)
VALUES ('00000000-0000-0000-0000-000000000099','PIPELINE',
    '00000000-0000-0000-0000-000000000080','00000000-0000-0000-0000-000000000001',
    'RUNNING',2,'00000000-0000-0000-0000-000000000098',1,clock_timestamp()+interval '5 minutes');
SET SESSION AUTHORIZATION coreanalytics_app;
DO $test$
BEGIN
    ASSERT public.test_pipeline_cancel('00000000-0000-0000-0000-000000000001',
        '00000000-0000-0000-0000-000000000099')->>'status'='RUNNING';
END
$test$;
RESET SESSION AUTHORIZATION;
DO $test$
BEGIN
    ASSERT ca_studio.c1_pipeline_heartbeat('00000000-0000-0000-0000-000000000099',
        '00000000-0000-0000-0000-000000000098',1,30);
    ASSERT ca_studio.c1_pipeline_complete('00000000-0000-0000-0000-000000000099',
        '00000000-0000-0000-0000-000000000098',1,'SUCCEEDED','{"outputs":[]}',NULL)='CANCELLED';
END
$test$;
