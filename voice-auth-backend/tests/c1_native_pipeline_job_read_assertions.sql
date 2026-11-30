CREATE FUNCTION public.test_pipeline_jobs(actor uuid, rid uuid, tamper boolean DEFAULT false)
RETURNS jsonb LANGUAGE plpgsql AS $test$
DECLARE epoch bigint := extract(epoch FROM clock_timestamp())::bigint; nonce uuid := gen_random_uuid(); sig text;
BEGIN
    sig:=encode(public.hmac(convert_to('studio-pipeline-jobs-v1|'||actor||'|'||coalesce(rid::text,'*')||
        '|'||epoch||'|'||nonce,'UTF8'),convert_to(repeat('x',32),'UTF8'),'sha256'),'hex');
    RETURN ca_studio.c1_native_pipeline_jobs(actor,rid,epoch,nonce,CASE WHEN tamper THEN repeat('0',64) ELSE sig END);
END
$test$;
SET SESSION AUTHORIZATION coreanalytics_app;
DO $test$
DECLARE
    actor uuid := '00000000-0000-0000-0000-000000000001';
    outsider uuid := '00000000-0000-0000-0000-000000000002';
    result jsonb; rid uuid;
BEGIN
    result:=public.test_pipeline_jobs(actor,NULL);
    ASSERT result->>'success'='true' AND jsonb_array_length(result->'data')>0;
    rid:=(result#>>'{data,0,run_id}')::uuid;
    ASSERT public.test_pipeline_jobs(actor,rid)->>'success'='true';
    ASSERT public.test_pipeline_jobs(outsider,rid)->>'success'='false';
    ASSERT public.test_pipeline_jobs(actor,rid,true)->>'success'='false';
    ASSERT public.test_pipeline_jobs(actor,gen_random_uuid())->>'success'='false';
    ASSERT result::text NOT LIKE '%result_manifest%' AND result::text NOT LIKE '%worker_id%';
END
$test$;
RESET SESSION AUTHORIZATION;
