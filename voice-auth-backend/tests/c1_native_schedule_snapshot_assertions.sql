INSERT INTO ca_studio.object_catalog(object_type,object_id,object_name,object_status)
VALUES ('SCHEDULE','00000000-0000-0000-0000-0000000000c0','Imported schedule','SHADOW_CATALOG_ONLY');
INSERT INTO ca_studio.object_owner(object_type,object_id,owner_user_id)
VALUES ('SCHEDULE','00000000-0000-0000-0000-0000000000c0','00000000-0000-0000-0000-000000000001');
INSERT INTO ca_studio.object_share(object_type,object_id,principal_type,principal_id,access_role)
VALUES ('SCHEDULE','00000000-0000-0000-0000-0000000000c0','USER','00000000-0000-0000-0000-000000000002','VIEWER');
INSERT INTO ca_studio.object_document(object_type,object_id,version,document)
VALUES ('SCHEDULE','00000000-0000-0000-0000-0000000000c0',1,
    '{"source":"BEAM","definition_state":"LIST_SNAPSHOT_EXECUTION_DISABLED","definition":{"target_type":"STORED","target_id":"00000000-0000-0000-0000-000000000061","frequency":"DAILY","time_of_day":"07:00","enabled":true}}');

CREATE FUNCTION public.test_schedule_snapshot(actor uuid)
RETURNS jsonb LANGUAGE plpgsql AS $test$
DECLARE
    epoch bigint := extract(epoch FROM clock_timestamp())::bigint;
    nonce uuid := gen_random_uuid();
    message text := actor||'|SCHEDULE|*|'||epoch||'|'||nonce;
BEGIN
    RETURN ca_studio.c1_native_schedule_snapshot_read(actor,epoch,nonce,
        encode(public.hmac(convert_to(message,'UTF8'),convert_to(repeat('x',32),'UTF8'),'sha256'),'hex'));
END
$test$;
SET SESSION AUTHORIZATION coreanalytics_app;
DO $test$
DECLARE result jsonb;
BEGIN
    result := public.test_schedule_snapshot('00000000-0000-0000-0000-000000000001');
    ASSERT result#>>'{data,0,schedule_name}'='Imported schedule';
    ASSERT result#>>'{data,0,enabled}'='false';
    ASSERT result#>>'{data,0,snapshot}'='true';
    ASSERT result#>'{data,0,next_run_at}'='null'::jsonb;
    ASSERT public.test_schedule_snapshot('00000000-0000-0000-0000-000000000002')->'data'='[]'::jsonb;
END
$test$;
RESET SESSION AUTHORIZATION;
DO $test$
BEGIN
    ASSERT NOT EXISTS (SELECT 1 FROM ca_studio.scheduler_state WHERE schedule_id='00000000-0000-0000-0000-0000000000c0');
END
$test$;
