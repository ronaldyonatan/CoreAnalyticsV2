UPDATE ca_studio.row_access_policy SET enabled=true,version=version+1,
    policy='{"format":"NATIVE_DIRECT_V1","column":"category","grants":[
        {"principal_type":"GROUP","principal_id":"00000000-0000-0000-0000-000000000012","values":["retail"]}]}'
WHERE dataset_id='00000000-0000-0000-0000-000000000061';
INSERT INTO ca_identity.user_group_member VALUES
    ('00000000-0000-0000-0000-000000000001','00000000-0000-0000-0000-000000000012');
INSERT INTO ca_studio.object_catalog(object_type,object_id,object_name,object_status)
VALUES ('PIPELINE','00000000-0000-0000-0000-0000000000ee','PDP pipeline fixture','NATIVE_DRAFT');
INSERT INTO ca_studio.object_owner(object_type,object_id,owner_user_id)
VALUES ('PIPELINE','00000000-0000-0000-0000-0000000000ee','00000000-0000-0000-0000-000000000001');
INSERT INTO ca_studio.object_share(object_type,object_id,principal_type,principal_id,access_role)
VALUES ('PIPELINE','00000000-0000-0000-0000-0000000000ee','USER','00000000-0000-0000-0000-000000000002','VIEWER');
INSERT INTO ca_studio.object_document(object_type,object_id,version,document)
VALUES ('PIPELINE','00000000-0000-0000-0000-0000000000ee',1,
    '{"source":"POSTGRES_NATIVE","definition_state":"NATIVE_EXECUTABLE","definition":{"graph":{
    "sources":[{"id":"in","kind":"dataset","dataset_id":"00000000-0000-0000-0000-000000000061"}],
    "nodes":[],"outputs":[{"id":"out","name":"Filtered fixture","input":{"node":"in","port":"main"}}]}}}');

CREATE FUNCTION public.test_pdp_run_manifest(p_run uuid)
RETURNS jsonb LANGUAGE sql AS $test$
    SELECT jsonb_build_object('outputs',jsonb_build_array(jsonb_build_object(
        'id','out','name','Filtered fixture','path',p_run||'/output-0','row_count',1,
        'schema','{"type":"struct","fields":[]}'::jsonb)));
$test$;

DO $test$
DECLARE
    actor uuid := '00000000-0000-0000-0000-000000000001';
    dataset uuid := '00000000-0000-0000-0000-000000000061';
    pipeline uuid := '00000000-0000-0000-0000-0000000000ee';
    worker uuid := gen_random_uuid();
    unpinned uuid := gen_random_uuid();
    stale uuid := gen_random_uuid();
    good uuid := '00000000-0000-0000-0000-0000000000ef';
    source jsonb;
BEGIN
    ASSERT NOT has_function_privilege('coreanalytics_app','ca_studio.c1_pipeline_input_context(uuid,uuid)','EXECUTE');
    ASSERT NOT has_table_privilege('coreanalytics_app','ca_studio.pipeline_source_snapshot','SELECT,INSERT,UPDATE,DELETE');
    INSERT INTO ca_studio.job_run(run_id,object_type,object_id,requested_by,run_status,pipeline_version,
        worker_id,lease_generation,lease_expires_at)
    SELECT run,'PIPELINE',pipeline,actor,'RUNNING',1,worker,1,clock_timestamp()+interval '5 minutes'
    FROM unnest(ARRAY[unpinned,stale,good]) AS job(run);
    ASSERT ca_studio.c1_pipeline_execution_authorize(good,worker,1);
    ASSERT ca_studio.c1_pipeline_direct_source(stale,worker,2,dataset)->>'success'='false';
    ASSERT ca_studio.c1_pipeline_complete(unpinned,worker,1,'SUCCEEDED',public.test_pdp_run_manifest(unpinned),NULL)='FAILED';
    source := ca_studio.c1_pipeline_direct_source(stale,worker,1,dataset);
    ASSERT source#>'{data,restriction}'='{"protected":true,"column":"category","values":["retail"]}';
    ASSERT NOT (source->'data' ? 'password' OR source->'data' ? 'ciphertext_hex');
    UPDATE ca_studio.row_access_policy SET version=version+1 WHERE dataset_id=dataset;
    ASSERT ca_studio.c1_pipeline_direct_source(stale,worker,1,dataset)->>'success'='false';
    ASSERT ca_studio.c1_pipeline_complete(stale,worker,1,'SUCCEEDED',public.test_pdp_run_manifest(stale),NULL)='FAILED';
    ASSERT NOT EXISTS (SELECT 1 FROM ca_studio.pipeline_output WHERE run_id IN (unpinned,stale));
    ASSERT EXISTS (SELECT 1 FROM ca_studio.job_run WHERE run_id=stale AND error_code='BATCH_SOURCE_AUTHORIZATION_CHANGED');
    source := ca_studio.c1_pipeline_direct_source(good,worker,1,dataset);
    ASSERT source#>'{data,restriction}'='{"protected":true,"column":"category","values":["retail"]}';
    ASSERT ca_studio.c1_pipeline_complete(good,worker,1,'SUCCEEDED',public.test_pdp_run_manifest(good),NULL)='SUCCEEDED';
END
$test$;

SET SESSION AUTHORIZATION coreanalytics_app;
DO $test$
DECLARE
    actor uuid := '00000000-0000-0000-0000-000000000001';
    outsider uuid := '00000000-0000-0000-0000-000000000002';
    admin_id uuid := '00000000-0000-0000-0000-000000000003';
    good uuid := '00000000-0000-0000-0000-0000000000ef';
    entry jsonb;
    oid uuid;
BEGIN
    SELECT item INTO entry FROM jsonb_array_elements(public.test_pipeline_outputs(actor,NULL)->'data') AS item
        WHERE item->>'run_id'=good::text;
    oid := (entry->>'output_version_id')::uuid;
    ASSERT entry->>'private_output'='true' AND NOT (entry ? 'authorization_token');
    ASSERT public.test_pipeline_outputs(actor,oid)->>'success'='true';
    ASSERT public.test_pipeline_outputs(outsider,oid)->>'success'='false';
    ASSERT public.test_pipeline_outputs(admin_id,oid)->>'success'='false';
END
$test$;
RESET SESSION AUTHORIZATION;

DELETE FROM ca_identity.user_group_member
WHERE user_id='00000000-0000-0000-0000-000000000001' AND group_id='00000000-0000-0000-0000-000000000012';
SET SESSION AUTHORIZATION coreanalytics_app;
DO $test$
BEGIN
    ASSERT NOT (public.test_pipeline_outputs('00000000-0000-0000-0000-000000000001',NULL)->'data'
        @> '[{"run_id":"00000000-0000-0000-0000-0000000000ef"}]');
END
$test$;
RESET SESSION AUTHORIZATION;
UPDATE ca_studio.row_access_policy SET enabled=false,version=version+1
WHERE dataset_id='00000000-0000-0000-0000-000000000061';
SET SESSION AUTHORIZATION coreanalytics_app;
DO $test$
BEGIN
    ASSERT NOT (public.test_pipeline_outputs('00000000-0000-0000-0000-000000000001',NULL)->'data'
        @> '[{"run_id":"00000000-0000-0000-0000-0000000000ef"}]');
END
$test$;
RESET SESSION AUTHORIZATION;
