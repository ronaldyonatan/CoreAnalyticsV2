-- Use synthetic fixed input; the output record was committed by the queue test.
UPDATE ca_studio.object_document SET document=jsonb_set(document,'{definition,graph}',
    '{"sources":[{"id":"fixed","kind":"fixed"}],"nodes":[],"outputs":[]}'::jsonb)
WHERE object_type='PIPELINE' AND object_id='00000000-0000-0000-0000-000000000080' AND version=2;

CREATE FUNCTION public.test_pipeline_outputs(actor uuid, oid uuid, tamper boolean DEFAULT false)
RETURNS jsonb LANGUAGE plpgsql AS $test$
DECLARE epoch bigint := extract(epoch FROM clock_timestamp())::bigint; nonce uuid := gen_random_uuid(); sig text;
BEGIN
    sig:=encode(public.hmac(convert_to('studio-pipeline-output-v1|'||actor||'|'||coalesce(oid::text,'*')||
        '|'||epoch||'|'||nonce,'UTF8'),convert_to(repeat('x',32),'UTF8'),'sha256'),'hex');
    RETURN ca_studio.c1_native_pipeline_outputs(actor,oid,epoch,nonce,CASE WHEN tamper THEN repeat('0',64) ELSE sig END);
END
$test$;

SET SESSION AUTHORIZATION coreanalytics_app;
DO $test$
DECLARE
    actor uuid := '00000000-0000-0000-0000-000000000001';
    outsider uuid := '00000000-0000-0000-0000-000000000002';
    admin_id uuid := '00000000-0000-0000-0000-000000000003';
    output_id uuid;
    result jsonb;
BEGIN
    result:=public.test_pipeline_outputs(actor,NULL);
    ASSERT result->>'success'='true' AND jsonb_array_length(result->'data')=1;
    output_id:=(result#>>'{data,0,output_version_id}')::uuid;
    ASSERT public.test_pipeline_outputs(actor,output_id)->>'success'='true';
    ASSERT public.test_pipeline_outputs(admin_id,output_id)->>'success'='true';
    ASSERT public.test_pipeline_outputs(outsider,output_id)->>'success'='false';
    ASSERT public.test_pipeline_outputs(actor,output_id,true)->>'success'='false';
    ASSERT public.test_pipeline_outputs(actor,gen_random_uuid())->>'success'='false';
    ASSERT result::text NOT LIKE '%storage_path%';
END
$test$;
RESET SESSION AUTHORIZATION;

-- A native dataset with enabled row policy is withheld.
UPDATE ca_studio.object_document SET document=jsonb_set(document,'{definition,graph,sources}',
    '[{"id":"source","kind":"dataset","dataset_id":"00000000-0000-0000-0000-000000000061"}]'::jsonb)
WHERE object_type='PIPELINE' AND object_id='00000000-0000-0000-0000-000000000080' AND version=2;
SET SESSION AUTHORIZATION coreanalytics_app;
DO $test$
BEGIN
    ASSERT public.test_pipeline_outputs('00000000-0000-0000-0000-000000000001',NULL)->'data'='[]'::jsonb;
END
$test$;
RESET SESSION AUTHORIZATION;


-- Removing the policy allows the native dataset owner to access output.
UPDATE ca_studio.row_access_policy SET enabled=false
WHERE dataset_id='00000000-0000-0000-0000-000000000061';
SET SESSION AUTHORIZATION coreanalytics_app;
DO $test$
BEGIN
    ASSERT jsonb_array_length(public.test_pipeline_outputs('00000000-0000-0000-0000-000000000001',NULL)->'data')=1;
    ASSERT public.test_pipeline_outputs('00000000-0000-0000-0000-000000000002',NULL)->'data'='[]'::jsonb;
END
$test$;
RESET SESSION AUTHORIZATION;

-- A missing or legacy dataset does not establish complete policy metadata.
UPDATE ca_studio.object_document SET document=jsonb_set(document,'{definition,graph,sources}',
    '[{"id":"source","kind":"dataset","dataset_id":"00000000-0000-0000-0000-000000000042"}]'::jsonb)
WHERE object_type='PIPELINE' AND object_id='00000000-0000-0000-0000-000000000080' AND version=2;
SET SESSION AUTHORIZATION coreanalytics_app;
DO $test$
BEGIN
    ASSERT public.test_pipeline_outputs('00000000-0000-0000-0000-000000000001',NULL)->'data'='[]'::jsonb;
END
$test$;
RESET SESSION AUTHORIZATION;
