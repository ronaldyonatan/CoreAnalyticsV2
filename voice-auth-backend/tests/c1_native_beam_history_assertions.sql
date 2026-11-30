INSERT INTO ca_studio.beam_verified_object(object_type,object_id,catalog_version,source_payload)
VALUES ('PIPELINE','00000000-0000-0000-0000-0000000000c1',1,'{}');
INSERT INTO ca_studio.beam_pipeline_job_history(run_id,pipeline_id,version,status,created_at,error_code)
VALUES ('00000000-0000-0000-0000-0000000000f8','00000000-0000-0000-0000-0000000000c1',1,
    'FAILED','2026-11-23T07:00:00Z','BATCH_TIMEOUT');
DELETE FROM ca_studio.object_share WHERE object_type='PIPELINE' AND object_id='00000000-0000-0000-0000-0000000000c1'
    AND principal_type='USER' AND principal_id='00000000-0000-0000-0000-000000000002';

SET SESSION AUTHORIZATION coreanalytics_app;
DO $test$
DECLARE
    actor uuid := '00000000-0000-0000-0000-000000000001';
    outsider uuid := '00000000-0000-0000-0000-000000000002';
    run uuid := '00000000-0000-0000-0000-0000000000f8';
    result jsonb;
BEGIN
    ASSERT NOT has_table_privilege(current_user,'ca_studio.beam_pipeline_job_history','SELECT,INSERT,UPDATE,DELETE');
    result := public.test_pipeline_jobs(actor,run);
    ASSERT result#>'{data,0}' @> '{"provider":"snapshot","status":"FAILED","error_code":"BATCH_TIMEOUT"}';
    ASSERT NOT (result#>'{data,0}' ? 'outputs_json');
    ASSERT public.test_pipeline_jobs(outsider,run)->>'success'='false';
    ASSERT public.test_pipeline_jobs(actor,run,true)->>'success'='false';
    ASSERT public.test_pipeline_jobs(actor,NULL)->'data' @> jsonb_build_array(jsonb_build_object('run_id',run));
END
$test$;
RESET SESSION AUTHORIZATION;
DO $test$
BEGIN
    ASSERT NOT EXISTS (SELECT 1 FROM ca_studio.job_run WHERE run_id='00000000-0000-0000-0000-0000000000f8');
END
$test$;
