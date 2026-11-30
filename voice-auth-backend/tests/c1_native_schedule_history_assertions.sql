CREATE FUNCTION public.test_schedule_history(actor uuid,tamper boolean DEFAULT false)
RETURNS jsonb LANGUAGE plpgsql AS $test$
DECLARE epoch bigint:=extract(epoch FROM clock_timestamp())::bigint;nonce uuid:=gen_random_uuid();signature text;
BEGIN
 signature:=encode(public.hmac(convert_to('studio-schedule-history-v1|'||actor||'|'||epoch||'|'||nonce,'UTF8'),convert_to(repeat('x',32),'UTF8'),'sha256'),'hex');
 RETURN ca_studio.c1_native_schedule_history(actor,epoch,nonce,CASE WHEN tamper THEN repeat('0',64) ELSE signature END);
END
$test$;
SET SESSION AUTHORIZATION coreanalytics_app;
DO $test$
DECLARE actor uuid:='00000000-0000-0000-0000-000000000001'; outsider uuid:='00000000-0000-0000-0000-000000000002'; result jsonb;
BEGIN
 result:=public.test_schedule_history(actor);
 ASSERT result->>'success'='true' AND jsonb_array_length(result->'data')=3;
 ASSERT public.test_schedule_history(outsider)->'data'='[]'::jsonb;
 ASSERT public.test_schedule_history(actor,true)->>'success'='false';
 ASSERT result::text NOT LIKE '%result_manifest%' AND result::text NOT LIKE '%worker_id%';
END
$test$;
RESET SESSION AUTHORIZATION;
