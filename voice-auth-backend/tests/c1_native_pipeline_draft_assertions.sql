CREATE FUNCTION public.test_pipeline_draft(actor uuid, oid uuid, payload jsonb,
  nonce uuid DEFAULT gen_random_uuid(), tamper boolean DEFAULT false) RETURNS jsonb
LANGUAGE plpgsql AS $test$
DECLARE epoch bigint := extract(epoch FROM clock_timestamp())::bigint; body text := payload::text; sig text;
BEGIN
 sig:=encode(public.hmac(convert_to('studio-pipeline-draft-v1|'||actor||'|PIPELINE|'||oid||'|'||
     epoch||'|'||nonce||'|'||body,'UTF8'),convert_to(repeat('x',32),'UTF8'),'sha256'),'hex');
 RETURN ca_studio.c1_native_pipeline_draft(actor,oid,epoch,nonce,CASE WHEN tamper THEN body||' ' ELSE body END,sig);
END
$test$;
SET SESSION AUTHORIZATION coreanalytics_app;
DO $test$
DECLARE
 actor uuid := '00000000-0000-0000-0000-000000000001';
 outsider uuid := '00000000-0000-0000-0000-000000000002';
 oid uuid := '00000000-0000-0000-0000-000000000080';
 nonce uuid := gen_random_uuid();
 body jsonb := '{"action":"CREATE","name":"Fixture","document":{"nodes":[],"edges":[],"graph":null}}';
BEGIN
 ASSERT public.test_pipeline_draft(actor,oid,body,nonce,true)->>'success'='false';
 ASSERT public.test_pipeline_draft(actor,oid,body,nonce)->>'version'='1';
 ASSERT public.test_pipeline_draft(actor,oid,body,nonce)->>'success'='false';
 ASSERT public.test_pipeline_draft(outsider,oid,'{"action":"GET"}')->>'success'='false';
 ASSERT public.test_pipeline_draft(actor,oid,'{"action":"GET"}')#>>'{document,graph}' IS NULL;
 ASSERT public.test_pipeline_draft(actor,oid,'{"action":"GET"}')->>'pipeline_name'='Fixture';
 ASSERT public.test_pipeline_draft(actor,oid,body || '{"action":"UPDATE","expected_version":0}')->>'code'='PIPELINE_VERSION_CONFLICT';
 ASSERT public.test_pipeline_draft(actor,oid,body || '{"action":"UPDATE","expected_version":1}')->>'version'='2';
 ASSERT public.test_pipeline_draft(actor,oid,body || '{"action":"UPDATE","expected_version":2,"document":{"graph":{}}}')->>'code'='PIPELINE_DRAFT_ONLY';
END
$test$;
RESET SESSION AUTHORIZATION;
DO $test$
BEGIN
 ASSERT (SELECT count(*) FROM ca_studio.object_document WHERE object_id='00000000-0000-0000-0000-000000000080')=2;
 ASSERT (SELECT count(*) FROM ca_studio.change_audit WHERE object_id='00000000-0000-0000-0000-000000000080')=2;
END
$test$;
