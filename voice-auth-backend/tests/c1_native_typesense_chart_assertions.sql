UPDATE ca_studio.connection_metadata SET connector_type='typesense' WHERE connection_id='00000000-0000-0000-0000-000000000060';
UPDATE ca_studio.dataset_source_binding SET source_kind='COLLECTION' WHERE dataset_id='00000000-0000-0000-0000-000000000061';
SET SESSION AUTHORIZATION coreanalytics_app;
DO $test$
DECLARE actor uuid:='00000000-0000-0000-0000-000000000001'; outsider uuid:='00000000-0000-0000-0000-000000000002';
 chart uuid:='00000000-0000-0000-0000-0000000000b1'; dash uuid:='00000000-0000-0000-0000-0000000000b2';
 chart_body jsonb:='{"action":"CREATE","name":"Collection chart","config":{"dataset_id":"00000000-0000-0000-0000-000000000061","dataset_kind":"DIRECT","dimension":"category","aggregation":"count","chart_type":"bar"}}';
 dash_body jsonb:='{"action":"CREATE","name":"Collection dashboard","document":{"version":1,"cards":[{"chart_id":"00000000-0000-0000-0000-0000000000b1"}],"style":{}}}';
BEGIN
 ASSERT public.test_chart_draft(outsider,chart,chart_body)->>'success'='false';
 ASSERT public.test_chart_draft(actor,chart,chart_body)->>'success'='true';
 ASSERT public.test_dashboard_draft(actor,dash,dash_body)->>'success'='true';
 ASSERT public.test_dashboard_draft(outsider,dash,'{"action":"GET"}')->>'success'='false';
END
$test$;
RESET SESSION AUTHORIZATION;
UPDATE ca_studio.row_access_policy SET enabled=true WHERE dataset_id='00000000-0000-0000-0000-000000000061';
SET SESSION AUTHORIZATION coreanalytics_app;
DO $test$
BEGIN
 ASSERT public.test_chart_draft('00000000-0000-0000-0000-000000000001','00000000-0000-0000-0000-0000000000b1','{"action":"GET"}')->>'success'='false';
 ASSERT public.test_dashboard_draft('00000000-0000-0000-0000-000000000001','00000000-0000-0000-0000-0000000000b2','{"action":"GET"}')->>'success'='false';
END
$test$;
RESET SESSION AUTHORIZATION;
UPDATE ca_studio.row_access_policy SET enabled=false WHERE dataset_id='00000000-0000-0000-0000-000000000061';
UPDATE ca_studio.connection_metadata SET connector_type='sqlserver' WHERE connection_id='00000000-0000-0000-0000-000000000060';
SET SESSION AUTHORIZATION coreanalytics_app;
DO $test$
BEGIN
 ASSERT public.test_chart_draft('00000000-0000-0000-0000-000000000001','00000000-0000-0000-0000-0000000000b1','{"action":"GET"}')->>'success'='false';
END
$test$;
RESET SESSION AUTHORIZATION;
UPDATE ca_studio.dataset_source_binding SET source_kind='RELATION' WHERE dataset_id='00000000-0000-0000-0000-000000000061';
