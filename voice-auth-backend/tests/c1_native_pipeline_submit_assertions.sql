-- Mark only the synthetic fixture executable. Business definitions are untouched.
UPDATE ca_studio.object_document SET document=jsonb_set(
    jsonb_set(document,'{definition_state}','"NATIVE_EXECUTABLE"'),
    '{definition,graph}','{"sources":[{"id":"fixed","kind":"fixed"}],"nodes":[],"outputs":[]}')
WHERE object_type='PIPELINE' AND object_id='00000000-0000-0000-0000-000000000080' AND version=2;

CREATE FUNCTION public.test_pipeline_submit(actor uuid, pipeline uuid, version integer, request_id uuid,
    tamper boolean DEFAULT false) RETURNS jsonb LANGUAGE plpgsql AS $test$
DECLARE epoch bigint := extract(epoch FROM clock_timestamp())::bigint; nonce uuid := gen_random_uuid(); sig text;
BEGIN
 sig:=encode(public.hmac(convert_to('studio-pipeline-submit-v1|'||actor||'|PIPELINE|'||pipeline||'|'||
     epoch||'|'||nonce||'|'||version||'|'||request_id,'UTF8'),convert_to(repeat('x',32),'UTF8'),'sha256'),'hex');
 RETURN ca_studio.c1_native_pipeline_submit(actor,pipeline,version,request_id,epoch,nonce,
      CASE WHEN tamper THEN repeat('0',64) ELSE sig END);
END
$test$;

SET SESSION AUTHORIZATION coreanalytics_app;
DO $test$
DECLARE
 owner_id uuid := '00000000-0000-0000-0000-000000000001';
 outsider uuid := '00000000-0000-0000-0000-000000000002';
 pipeline uuid := '00000000-0000-0000-0000-000000000080';
 request_id uuid := gen_random_uuid();
 first jsonb;
BEGIN
 ASSERT public.test_pipeline_submit(owner_id,pipeline,2,request_id,true)->>'success'='false';
 ASSERT public.test_pipeline_submit(outsider,pipeline,2,request_id)->>'success'='false';
 ASSERT public.test_pipeline_submit(owner_id,pipeline,1,request_id)->>'code'='PIPELINE_NOT_READY';
 first:=public.test_pipeline_submit(owner_id,pipeline,2,request_id);
 ASSERT first->>'status'='QUEUED';
 ASSERT public.test_pipeline_submit(owner_id,pipeline,2,request_id)->>'run_id'=first->>'run_id';
 ASSERT NOT has_table_privilege(current_user,'ca_studio.job_run','SELECT,INSERT,UPDATE,DELETE');
END
$test$;
RESET SESSION AUTHORIZATION;
