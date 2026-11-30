-- Reset synthetic job after negative cancellation check in the prior fixture.
UPDATE ca_studio.job_run SET cancel_requested=false WHERE run_id='00000000-0000-0000-0000-0000000000aa';
DO $test$
DECLARE
    rid uuid := '00000000-0000-0000-0000-0000000000aa';
    worker uuid := '00000000-0000-0000-0000-0000000000ab';
    ds uuid := '00000000-0000-0000-0000-000000000061';
    src jsonb; envelope jsonb; dver integer; cver integer;
BEGIN
    src:=ca_studio.c1_pipeline_direct_source(rid,worker,2,ds);
    ASSERT src->>'success'='true';
    dver:=(src#>>'{data,dataset_version}')::integer; cver:=(src#>>'{data,connection_version}')::integer;
    envelope:=ca_studio.c1_pipeline_direct_source_target(rid,worker,2,ds,dver,cver);
    ASSERT envelope->>'success'='true' AND length(envelope->>'ciphertext_hex')>0;
    ASSERT envelope::text NOT LIKE '%password%';
    ASSERT ca_studio.c1_pipeline_direct_source_target(rid,worker,2,ds,dver,cver+1)->>'success'='false';
    ASSERT ca_studio.c1_pipeline_direct_source_target(rid,worker,2,ds,dver+1,cver)->>'success'='false';
    ASSERT ca_studio.c1_pipeline_direct_source_target(rid,gen_random_uuid(),2,ds,dver,cver)->>'success'='false';
    UPDATE ca_studio.row_access_policy SET enabled=true WHERE dataset_id=ds;
    ASSERT ca_studio.c1_pipeline_direct_source_target(rid,worker,2,ds,dver,cver)->>'success'='false';
    UPDATE ca_studio.row_access_policy SET enabled=false WHERE dataset_id=ds;
    ASSERT NOT has_function_privilege('coreanalytics_app','ca_studio.c1_pipeline_direct_source_target(uuid,uuid,bigint,uuid,integer,integer)','EXECUTE');
END
$test$;
