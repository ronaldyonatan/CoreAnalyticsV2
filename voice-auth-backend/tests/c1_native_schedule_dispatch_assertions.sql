CREATE FUNCTION public.test_schedule_toggle(actor uuid,oid uuid,enabled boolean,tamper boolean DEFAULT false)
RETURNS jsonb LANGUAGE plpgsql AS $test$
DECLARE epoch bigint:=extract(epoch FROM clock_timestamp())::bigint;nonce uuid:=gen_random_uuid();signature text;
BEGIN
 signature:=encode(public.hmac(convert_to('studio-schedule-toggle-v1|'||actor||'|SCHEDULE|'||oid||'|'||epoch||'|'||nonce||'|'||enabled::text,'UTF8'),convert_to(repeat('x',32),'UTF8'),'sha256'),'hex');
 RETURN ca_studio.c1_native_schedule_toggle(actor,oid,enabled,epoch,nonce,CASE WHEN tamper THEN repeat('0',64) ELSE signature END);
END
$test$;
SET SESSION AUTHORIZATION coreanalytics_app;
DO $test$
DECLARE actor uuid:='00000000-0000-0000-0000-000000000001'; outsider uuid:='00000000-0000-0000-0000-000000000002';
        oid uuid:='00000000-0000-0000-0000-0000000000ac'; first jsonb;
BEGIN
 ASSERT public.test_schedule_toggle(actor,oid,true,true)->>'success'='false';
 ASSERT public.test_schedule_toggle(outsider,oid,true)->>'success'='false';
 first:=public.test_schedule_toggle(actor,oid,true);
 ASSERT first->>'enabled'='true' AND (first->>'next_run_at')::timestamptz>clock_timestamp();
 ASSERT public.test_schedule_toggle(actor,oid,true)->>'next_run_at'=first->>'next_run_at';
 ASSERT NOT has_function_privilege(current_user,'ca_studio.c1_native_schedule_tick()','EXECUTE');
END
$test$;
RESET SESSION AUTHORIZATION;
UPDATE ca_studio.scheduler_state SET next_fire_at=clock_timestamp()-interval '1 minute'
WHERE schedule_id='00000000-0000-0000-0000-0000000000ac';
DO $test$
DECLARE event jsonb;rid uuid;
BEGIN
 event:=ca_studio.c1_native_schedule_tick();
 ASSERT event->>'has_event'='true' AND event->>'result'='QUEUED';
 rid:=(event->>'run_id')::uuid;
 ASSERT EXISTS(SELECT 1 FROM ca_studio.job_run WHERE run_id=rid AND run_status='QUEUED' AND pipeline_version=4);
 ASSERT (ca_studio.c1_native_schedule_tick()->>'has_event')='false';
 ASSERT (SELECT count(*) FROM ca_studio.schedule_dispatch WHERE schedule_id='00000000-0000-0000-0000-0000000000ac')=1;
END
$test$;
CREATE EXTENSION dblink;
SELECT dblink_connect('tick_a','host='||current_setting('unix_socket_directories')||' dbname=coreanalytics');
SELECT dblink_connect('tick_b','host='||current_setting('unix_socket_directories')||' dbname=coreanalytics');
UPDATE ca_studio.scheduler_state SET next_fire_at=clock_timestamp()-interval '1 minute'
WHERE schedule_id='00000000-0000-0000-0000-0000000000ac';
SELECT dblink_send_query('tick_a','SELECT ca_studio.c1_native_schedule_tick()');
SELECT dblink_send_query('tick_b','SELECT ca_studio.c1_native_schedule_tick()');
CREATE TEMP TABLE c1_tick_results(result jsonb);
INSERT INTO c1_tick_results SELECT result FROM dblink_get_result('tick_a') AS x(result jsonb);
INSERT INTO c1_tick_results SELECT result FROM dblink_get_result('tick_b') AS x(result jsonb);
DO $test$
BEGIN
 ASSERT (SELECT count(*) FROM c1_tick_results WHERE result->>'result'='QUEUED')=1;
 ASSERT (SELECT count(*) FROM c1_tick_results WHERE result->>'has_event'='false')=1;
 ASSERT (SELECT count(*) FROM ca_studio.schedule_dispatch WHERE schedule_id='00000000-0000-0000-0000-0000000000ac' AND result_code='QUEUED')=2;
END
$test$;
SELECT dblink_disconnect('tick_a');
SELECT dblink_disconnect('tick_b');
UPDATE ca_studio.scheduler_state SET next_fire_at=clock_timestamp()-interval '1 minute'
WHERE schedule_id='00000000-0000-0000-0000-0000000000ac';
UPDATE ca_identity.user_account SET is_active=false WHERE user_id='00000000-0000-0000-0000-000000000001';
DO $test$
BEGIN
 ASSERT ca_studio.c1_native_schedule_tick()->>'result'='ACCESS_REVOKED';
 ASSERT (SELECT NOT enabled AND next_fire_at IS NULL FROM ca_studio.scheduler_state WHERE schedule_id='00000000-0000-0000-0000-0000000000ac');
 ASSERT (SELECT count(*) FROM ca_studio.schedule_dispatch WHERE schedule_id='00000000-0000-0000-0000-0000000000ac' AND result_code='QUEUED')=2;
END
$test$;
UPDATE ca_identity.user_account SET is_active=true WHERE user_id='00000000-0000-0000-0000-000000000001';
