INSERT INTO ca_studio.beam_verified_object(object_type,object_id,catalog_version,source_payload)
VALUES ('SCHEDULE','00000000-0000-0000-0000-0000000000c0',1,
    '{"source_enabled":true,"definition":{"schedule_id":"00000000-0000-0000-0000-0000000000c0",
    "schedule_name":"Verified schedule","target_type":"STORED","target_id":"00000000-0000-0000-0000-000000000061",
    "frequency":"DAILY","time_of_day":"08:00","repeat_minutes":30,"enabled":false}}');
INSERT INTO ca_studio.scheduler_state(schedule_id,target_type,target_id,schedule_definition,enabled)
SELECT object_id,'DATASET',(source_payload#>>'{definition,target_id}')::uuid,source_payload->'definition',false
FROM ca_studio.beam_verified_object WHERE object_type='SCHEDULE';
DELETE FROM ca_studio.object_share WHERE object_type='DATASET' AND object_id='00000000-0000-0000-0000-000000000061'
    AND principal_type='USER' AND principal_id='00000000-0000-0000-0000-000000000002';

SET SESSION AUTHORIZATION coreanalytics_app;
DO $test$
DECLARE current_entry jsonb;
BEGIN
    ASSERT NOT has_table_privilege(current_user,'ca_studio.beam_verified_object','SELECT,INSERT,UPDATE,DELETE');
    SELECT item INTO current_entry
    FROM jsonb_array_elements(public.test_schedule_snapshot('00000000-0000-0000-0000-000000000001')->'data') AS item
    WHERE item->>'schedule_id'='00000000-0000-0000-0000-0000000000c0';
    ASSERT current_entry @> '{"schedule_name":"Verified schedule","time_of_day":"08:00","repeat_minutes":30,
        "snapshot":true,"enabled":false,"next_run_at":null,"last_run_at":null}';
    ASSERT public.test_schedule_snapshot('00000000-0000-0000-0000-000000000002')->'data'='[]'::jsonb;
END
$test$;
RESET SESSION AUTHORIZATION;

DO $test$
BEGIN
    ASSERT NOT EXISTS (SELECT 1 FROM ca_studio.scheduler_state
        WHERE schedule_id='00000000-0000-0000-0000-0000000000c0' AND (enabled OR next_fire_at IS NOT NULL));
END
$test$;
