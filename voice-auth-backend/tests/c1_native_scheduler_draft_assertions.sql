CREATE FUNCTION public.test_schedule_draft(actor uuid, oid uuid, payload jsonb, tamper boolean DEFAULT false)
RETURNS jsonb LANGUAGE plpgsql AS $test$
DECLARE epoch bigint:=extract(epoch FROM clock_timestamp())::bigint; nonce uuid:=gen_random_uuid(); text_payload text:=payload::text; signature text;
BEGIN
 signature:=encode(public.hmac(convert_to('studio-schedule-draft-v1|'||actor||'|SCHEDULE|'||coalesce(oid::text,'*')||
   '|'||epoch||'|'||nonce||'|'||text_payload,'UTF8'),convert_to(repeat('x',32),'UTF8'),'sha256'),'hex');
 RETURN ca_studio.c1_native_schedule_draft(actor,oid,epoch,nonce,text_payload,CASE WHEN tamper THEN repeat('0',64) ELSE signature END);
END
$test$;
SET SESSION AUTHORIZATION coreanalytics_app;
DO $test$
DECLARE
 actor uuid:='00000000-0000-0000-0000-000000000001'; outsider uuid:='00000000-0000-0000-0000-000000000002';
 schedule uuid:='00000000-0000-0000-0000-0000000000ac';
 payload jsonb:='{"action":"CREATE","definition":{"schedule_name":"Synthetic schedule","target_type":"PIPELINE","target_id":"00000000-0000-0000-0000-000000000080","pipeline_version":4,"frequency":"DAILY","time_of_day":"07:00","enabled":false}}';
BEGIN
 ASSERT public.test_schedule_draft(actor,schedule,payload,true)->>'success'='false';
 ASSERT public.test_schedule_draft(outsider,schedule,payload)->>'success'='false';
 ASSERT public.test_schedule_draft(actor,schedule,jsonb_set(payload,'{definition,enabled}','true'))->>'code'='SCHEDULER_NATIVE_DRAFT_ONLY';
 ASSERT public.test_schedule_draft(actor,schedule,payload)->>'version'='1';
 ASSERT public.test_schedule_draft(actor,NULL,'{"action":"LIST"}')#>>'{data,0,schedule_id}'=schedule::text;
 ASSERT public.test_schedule_draft(outsider,NULL,'{"action":"LIST"}')->'data'='[]'::jsonb;
 ASSERT public.test_schedule_draft(outsider,schedule,payload||'{"action":"UPDATE"}')->>'success'='false';
 ASSERT public.test_schedule_draft(actor,schedule,payload||'{"action":"UPDATE"}')->>'version'='2';
 ASSERT NOT has_table_privilege(current_user,'ca_studio.scheduler_state','SELECT,INSERT,UPDATE,DELETE');
END
$test$;
RESET SESSION AUTHORIZATION;
DO $test$
BEGIN
 ASSERT (SELECT enabled=false AND next_fire_at IS NULL FROM ca_studio.scheduler_state WHERE schedule_id='00000000-0000-0000-0000-0000000000ac');
END
$test$;
