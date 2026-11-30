SET SESSION AUTHORIZATION coreanalytics_app;
DO $test$
DECLARE item jsonb;
BEGIN
 item:=public.test_schedule_draft('00000000-0000-0000-0000-000000000001',NULL,'{"action":"LIST"}')#>'{data,0}';
 ASSERT item->>'schedule_id'='00000000-0000-0000-0000-0000000000ac';
 ASSERT item->>'target_name' IS NOT NULL AND item->>'last_run_at' IS NOT NULL;
END
$test$;
RESET SESSION AUTHORIZATION;
