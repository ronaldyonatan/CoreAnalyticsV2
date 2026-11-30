-- Isolated synthetic job only. No credentials are returned by the gateway.
UPDATE ca_studio.connection_metadata SET is_active=true
WHERE connection_id='00000000-0000-0000-0000-000000000060';
INSERT INTO ca_studio.object_document(object_type,object_id,version,document)
VALUES ('PIPELINE','00000000-0000-0000-0000-000000000080',23,
    '{"source":"POSTGRES_NATIVE","definition_state":"NATIVE_EXECUTABLE","definition":{"graph":{"sources":[{"id":"in","kind":"dataset","dataset_id":"00000000-0000-0000-0000-000000000061"}],"nodes":[],"outputs":[]}}}');
INSERT INTO ca_studio.job_run(run_id,object_type,object_id,requested_by,run_status,pipeline_version,worker_id,lease_generation,lease_expires_at)
VALUES ('00000000-0000-0000-0000-0000000000aa','PIPELINE','00000000-0000-0000-0000-000000000080',
        '00000000-0000-0000-0000-000000000001','RUNNING',23,'00000000-0000-0000-0000-0000000000ab',2,clock_timestamp()+interval '5 minutes');
DO $test$
DECLARE
    rid uuid := '00000000-0000-0000-0000-0000000000aa';
    worker uuid := '00000000-0000-0000-0000-0000000000ab';
    ds uuid := '00000000-0000-0000-0000-000000000061';
    result jsonb;
BEGIN
    result:=ca_studio.c1_pipeline_direct_source(rid,worker,2,ds);
    ASSERT result->>'success'='true' AND result#>>'{data,source_name}'='fixture';
    ASSERT result::text NOT LIKE '%ciphertext%' AND result::text NOT LIKE '%password%';
    ASSERT ca_studio.c1_pipeline_direct_source(rid,gen_random_uuid(),2,ds)->>'success'='false';
    ASSERT ca_studio.c1_pipeline_direct_source(rid,worker,1,ds)->>'success'='false';
    ASSERT ca_studio.c1_pipeline_direct_source(rid,worker,2,gen_random_uuid())->>'success'='false';
    UPDATE ca_identity.user_account SET is_active=false WHERE user_id='00000000-0000-0000-0000-000000000001';
    ASSERT ca_studio.c1_pipeline_direct_source(rid,worker,2,ds)->>'success'='false';
    UPDATE ca_identity.user_account SET is_active=true WHERE user_id='00000000-0000-0000-0000-000000000001';
    UPDATE ca_studio.object_owner SET owner_user_id='00000000-0000-0000-0000-000000000002'
    WHERE object_type='DATASET' AND object_id=ds;
    ASSERT ca_studio.c1_pipeline_direct_source(rid,worker,2,ds)->>'success'='false';
    UPDATE ca_studio.object_owner SET owner_user_id='00000000-0000-0000-0000-000000000001'
    WHERE object_type='DATASET' AND object_id=ds;
    UPDATE ca_studio.object_owner SET owner_user_id='00000000-0000-0000-0000-000000000002'
    WHERE object_type='CONNECTION' AND object_id=(result#>>'{data,connection_id}')::uuid;
    ASSERT ca_studio.c1_pipeline_direct_source(rid,worker,2,ds)->>'success'='false';
    UPDATE ca_studio.object_owner SET owner_user_id='00000000-0000-0000-0000-000000000001'
    WHERE object_type='CONNECTION' AND object_id=(result#>>'{data,connection_id}')::uuid;
    UPDATE ca_studio.job_run SET lease_expires_at=clock_timestamp()-interval '1 second' WHERE run_id=rid;
    ASSERT ca_studio.c1_pipeline_direct_source(rid,worker,2,ds)->>'success'='false';
    UPDATE ca_studio.job_run SET lease_expires_at=clock_timestamp()+interval '5 minutes' WHERE run_id=rid;
    UPDATE ca_studio.row_access_policy SET enabled=true WHERE dataset_id=ds;
    ASSERT ca_studio.c1_pipeline_direct_source(rid,worker,2,ds)->>'success'='false';
    UPDATE ca_studio.row_access_policy SET enabled=false WHERE dataset_id=ds;
    UPDATE ca_studio.connection_metadata SET is_active=false WHERE connection_id=(result#>>'{data,connection_id}')::uuid;
    ASSERT ca_studio.c1_pipeline_direct_source(rid,worker,2,ds)->>'success'='false';
    UPDATE ca_studio.connection_metadata SET is_active=true WHERE connection_id=(result#>>'{data,connection_id}')::uuid;
    UPDATE ca_studio.job_run SET cancel_requested=true WHERE run_id=rid;
    ASSERT ca_studio.c1_pipeline_direct_source(rid,worker,2,ds)->>'success'='false';
    ASSERT NOT has_function_privilege('coreanalytics_app','ca_studio.c1_pipeline_direct_source(uuid,uuid,bigint,uuid)','EXECUTE');
END
$test$;
