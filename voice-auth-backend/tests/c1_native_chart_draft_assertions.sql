CREATE FUNCTION public.test_chart_draft(actor uuid, oid uuid, payload jsonb, tamper boolean DEFAULT false)
RETURNS jsonb LANGUAGE plpgsql AS $test$
DECLARE epoch bigint:=extract(epoch FROM clock_timestamp())::bigint;nonce uuid:=gen_random_uuid();body text:=payload::text;signature text;
BEGIN
 signature:=encode(public.hmac(convert_to('studio-chart-draft-v1|'||actor||'|CHART|'||coalesce(oid::text,'*')||'|'||epoch||'|'||nonce||'|'||body,'UTF8'),convert_to(repeat('x',32),'UTF8'),'sha256'),'hex');
 RETURN ca_studio.c1_native_chart_draft(actor,oid,epoch,nonce,body,CASE WHEN tamper THEN repeat('0',64) ELSE signature END);
END
$test$;
SET SESSION AUTHORIZATION coreanalytics_app;
DO $test$
DECLARE
 actor uuid:='00000000-0000-0000-0000-000000000001';outsider uuid:='00000000-0000-0000-0000-000000000002';
 chart uuid:='00000000-0000-0000-0000-0000000000ad';
 payload jsonb:='{"action":"CREATE","name":"Synthetic chart","config":{"dataset_id":"00000000-0000-0000-0000-000000000061","dataset_kind":"DIRECT","dimension":"category","aggregation":"count","chart_type":"bar"}}';
BEGIN
 ASSERT public.test_chart_draft(actor,chart,payload,true)->>'success'='false';
 ASSERT public.test_chart_draft(outsider,chart,payload)->>'success'='false';
 ASSERT public.test_chart_draft(actor,chart,payload)->>'version'='1';
 ASSERT public.test_chart_draft(actor,chart,'{"action":"GET"}')#>>'{data,name}'='Synthetic chart';
 ASSERT jsonb_array_length(public.test_chart_draft(actor,NULL,'{"action":"LIST"}')->'data')=1;
 ASSERT public.test_chart_draft(outsider,chart,'{"action":"GET"}')->>'success'='false';
 ASSERT public.test_chart_draft(actor,chart,payload||'{"action":"UPDATE","expected_version":9}')->>'code'='CHART_VERSION_CONFLICT';
 ASSERT public.test_chart_draft(actor,chart,payload||'{"action":"UPDATE","expected_version":1}')->>'version'='2';
 ASSERT NOT has_table_privilege(current_user,'ca_studio.object_document','SELECT,INSERT,UPDATE,DELETE');
END
$test$;
RESET SESSION AUTHORIZATION;
UPDATE ca_studio.connection_metadata SET is_active=false WHERE connection_id='00000000-0000-0000-0000-000000000060';
SET SESSION AUTHORIZATION coreanalytics_app;
DO $test$
BEGIN
 ASSERT jsonb_array_length(public.test_chart_draft('00000000-0000-0000-0000-000000000001',NULL,'{"action":"LIST"}')->'data')=1;
END
$test$;
RESET SESSION AUTHORIZATION;
UPDATE ca_studio.connection_metadata SET is_active=true WHERE connection_id='00000000-0000-0000-0000-000000000060';
UPDATE ca_studio.row_access_policy SET enabled=true WHERE dataset_id='00000000-0000-0000-0000-000000000061';
SET SESSION AUTHORIZATION coreanalytics_app;
DO $test$
BEGIN
 ASSERT public.test_chart_draft('00000000-0000-0000-0000-000000000001','00000000-0000-0000-0000-0000000000ad','{"action":"GET"}')->>'success'='false';
 ASSERT public.test_chart_draft('00000000-0000-0000-0000-000000000001',NULL,'{"action":"LIST"}')->'data'='[]'::jsonb;
END
$test$;
RESET SESSION AUTHORIZATION;
UPDATE ca_studio.row_access_policy SET enabled=false WHERE dataset_id='00000000-0000-0000-0000-000000000061';
SET SESSION AUTHORIZATION coreanalytics_app;
DO $test$
BEGIN
 ASSERT public.test_chart_draft('00000000-0000-0000-0000-000000000001','00000000-0000-0000-0000-0000000000ad','{"action":"ARCHIVE"}')->>'success'='true';
 ASSERT public.test_chart_draft('00000000-0000-0000-0000-000000000001',NULL,'{"action":"LIST"}')->'data'='[]'::jsonb;
END
$test$;
RESET SESSION AUTHORIZATION;
