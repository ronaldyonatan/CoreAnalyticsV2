-- Exercise native Direct graph save, authorization, submission, and lease checks.
UPDATE ca_identity.user_account SET is_active=true WHERE user_id='00000000-0000-0000-0000-000000000001';
DO $test$
DECLARE
 actor uuid := '00000000-0000-0000-0000-000000000001';
 outsider uuid := '00000000-0000-0000-0000-000000000002';
 ds uuid := '00000000-0000-0000-0000-000000000061';
 rid uuid := '00000000-0000-0000-0000-0000000000aa';
 worker uuid := '00000000-0000-0000-0000-0000000000ab';
 graph jsonb := '{"sources":[{"id":"in","kind":"dataset","dataset_id":"00000000-0000-0000-0000-000000000061"}],"nodes":[],"outputs":[]}';
BEGIN
 ASSERT ca_studio.c1_pipeline_direct_sources_ready(actor,graph);
 ASSERT NOT ca_studio.c1_pipeline_direct_sources_ready(outsider,graph);
 ASSERT ca_studio.c1_pipeline_execution_authorize(rid,worker,2);
 UPDATE ca_studio.row_access_policy SET enabled=true WHERE dataset_id=ds;
 ASSERT NOT ca_studio.c1_pipeline_direct_sources_ready(actor,graph);
 ASSERT NOT ca_studio.c1_pipeline_execution_authorize(rid,worker,2);
 UPDATE ca_studio.row_access_policy SET enabled=false WHERE dataset_id=ds;
 ASSERT ca_studio.c1_pipeline_execution_authorize(rid,worker,2);
 ASSERT NOT has_function_privilege('coreanalytics_app','ca_studio.c1_pipeline_direct_sources_ready(uuid,jsonb)','EXECUTE');
END
$test$;
SET SESSION AUTHORIZATION coreanalytics_app;
DO $test$
DECLARE
 actor uuid := '00000000-0000-0000-0000-000000000001';
 outsider uuid := '00000000-0000-0000-0000-000000000002';
 pipeline uuid := '00000000-0000-0000-0000-000000000080';
 request_id uuid := gen_random_uuid();
 data jsonb := '{"action":"UPDATE","expected_version":3,"name":"Dataset fixture",
   "document":{"nodes":[],"edges":[],"graph":{"sources":[{"id":"in","kind":"dataset","dataset_id":"00000000-0000-0000-0000-000000000061"}],"nodes":[],"outputs":[]}}}';
 first jsonb;
BEGIN
 ASSERT public.test_pipeline_draft(actor,pipeline,data)->>'version'='4';
 ASSERT public.test_pipeline_submit(outsider,pipeline,4,gen_random_uuid())->>'success'='false';
 first:=public.test_pipeline_submit(actor,pipeline,4,request_id);
 ASSERT first->>'status'='QUEUED';
 ASSERT public.test_pipeline_submit(actor,pipeline,4,request_id)->>'run_id'=first->>'run_id';
END
$test$;
RESET SESSION AUTHORIZATION;
