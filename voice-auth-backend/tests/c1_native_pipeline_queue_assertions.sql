INSERT INTO ca_studio.job_run(run_id,object_type,object_id,requested_by,run_status,request_id,pipeline_version)
VALUES ('00000000-0000-0000-0000-000000000090','PIPELINE','00000000-0000-0000-0000-000000000080',
        '00000000-0000-0000-0000-000000000001','QUEUED','00000000-0000-0000-0000-000000000091',1);
DO $test$
DECLARE
    worker uuid := '00000000-0000-0000-0000-000000000092';
    claimed record;
BEGIN
    SELECT * INTO claimed FROM ca_studio.c1_pipeline_claim(worker,30);
    ASSERT claimed.run_id='00000000-0000-0000-0000-000000000090';
    ASSERT claimed.lease_generation=1;
    ASSERT NOT ca_studio.c1_pipeline_heartbeat(claimed.run_id,worker,claimed.lease_generation,30);
    ASSERT ca_studio.c1_pipeline_leased_document(claimed.run_id,worker,claimed.lease_generation)->'graph'='null'::jsonb;
    BEGIN
        PERFORM ca_studio.c1_pipeline_leased_document(claimed.run_id,worker,claimed.lease_generation+1);
        RAISE EXCEPTION 'Wrong worker lease accepted';
    EXCEPTION WHEN raise_exception THEN
        IF SQLERRM <> 'PIPELINE_LEASE_LOST' THEN RAISE; END IF;
    END;
    BEGIN
        PERFORM ca_studio.c1_pipeline_heartbeat(claimed.run_id,worker,claimed.lease_generation+1,30);
        RAISE EXCEPTION 'Expected lease rejection';
    EXCEPTION WHEN raise_exception THEN
        IF SQLERRM <> 'PIPELINE_LEASE_LOST' THEN RAISE; END IF;
    END;
    ASSERT NOT EXISTS (SELECT 1 FROM ca_studio.c1_pipeline_claim(gen_random_uuid(),30));
    BEGIN
        INSERT INTO ca_studio.job_run(run_id,object_type,object_id,requested_by,run_status,request_id,pipeline_version)
        VALUES (gen_random_uuid(),'PIPELINE',claimed.object_id,claimed.requested_by,'QUEUED',
                '00000000-0000-0000-0000-000000000091',1);
        RAISE EXCEPTION 'Duplicate request accepted';
    EXCEPTION WHEN unique_violation THEN NULL;
    END;
    ASSERT NOT has_function_privilege('coreanalytics_app','ca_studio.c1_pipeline_claim(uuid,integer)','EXECUTE');
END
$test$;
DO $test$
DECLARE
    old_worker uuid := '00000000-0000-0000-0000-000000000092';
    new_worker uuid := '00000000-0000-0000-0000-000000000093';
    run uuid := '00000000-0000-0000-0000-000000000090';
    recovered record;
BEGIN
    UPDATE ca_studio.job_run SET lease_expires_at=clock_timestamp()-interval '1 second' WHERE run_id=run;
    BEGIN
        PERFORM ca_studio.c1_pipeline_complete(run,old_worker,1,'SUCCEEDED','{"outputs":[]}',NULL);
        RAISE EXCEPTION 'Expired lease accepted';
    EXCEPTION WHEN raise_exception THEN
        IF SQLERRM <> 'PIPELINE_LEASE_LOST' THEN RAISE; END IF;
    END;
    SELECT * INTO recovered FROM ca_studio.c1_pipeline_claim_recovery(new_worker,30);
    ASSERT recovered.run_id=run AND recovered.lease_generation=2;
    BEGIN
        PERFORM ca_studio.c1_pipeline_complete(run,old_worker,1,'FAILED',NULL,'BATCH_RECOVERY_REQUIRED');
        RAISE EXCEPTION 'Old worker accepted';
    EXCEPTION WHEN raise_exception THEN
        IF SQLERRM <> 'PIPELINE_LEASE_LOST' THEN RAISE; END IF;
    END;
    ASSERT ca_studio.c1_pipeline_cancel(run)='RUNNING';
    ASSERT ca_studio.c1_pipeline_heartbeat(run,new_worker,2,30);
    ASSERT ca_studio.c1_pipeline_complete(run,new_worker,2,'SUCCEEDED','{"outputs":[]}',NULL)='CANCELLED';
    ASSERT (SELECT result_manifest IS NULL AND finished_at IS NOT NULL AND worker_id IS NULL
            FROM ca_studio.job_run WHERE run_id=run);
    ASSERT NOT has_function_privilege('coreanalytics_app',
        'ca_studio.c1_pipeline_complete(uuid,uuid,bigint,text,jsonb,text)','EXECUTE');
END
$test$;

INSERT INTO ca_studio.job_run(run_id,object_type,object_id,requested_by,run_status,pipeline_version)
VALUES ('00000000-0000-0000-0000-000000000094','PIPELINE','00000000-0000-0000-0000-000000000080',
        '00000000-0000-0000-0000-000000000001','QUEUED',1);
DO $test$
BEGIN
    ASSERT ca_studio.c1_pipeline_cancel('00000000-0000-0000-0000-000000000094')='CANCELLED';
    ASSERT NOT EXISTS (SELECT 1 FROM ca_studio.c1_pipeline_claim(gen_random_uuid(),30));
END
$test$;
INSERT INTO ca_studio.job_run(run_id,object_type,object_id,requested_by,run_status,pipeline_version)
VALUES ('00000000-0000-0000-0000-000000000095','PIPELINE','00000000-0000-0000-0000-000000000080',
        '00000000-0000-0000-0000-000000000001','QUEUED',2);
DO $test$
DECLARE
    worker uuid := '00000000-0000-0000-0000-000000000092';
    claimed record;
BEGIN
    SELECT * INTO claimed FROM ca_studio.c1_pipeline_claim(worker,30);
    ASSERT claimed.run_id='00000000-0000-0000-0000-000000000095';
    ASSERT ca_studio.c1_pipeline_complete(claimed.run_id,worker,claimed.lease_generation,
        'SUCCEEDED','{"outputs":[]}',NULL)='SUCCEEDED';
    ASSERT (SELECT result_manifest='{"outputs":[]}'::jsonb AND worker_id IS NULL
            FROM ca_studio.job_run WHERE run_id=claimed.run_id);
    BEGIN
        PERFORM ca_studio.c1_pipeline_complete(claimed.run_id,worker,claimed.lease_generation,'FAILED',NULL,'FAIL');
        RAISE EXCEPTION 'Completed job accepted';
    EXCEPTION WHEN raise_exception THEN
        IF SQLERRM <> 'PIPELINE_LEASE_LOST' THEN RAISE; END IF;
    END;
    BEGIN
        INSERT INTO ca_studio.job_run(run_id,object_type,object_id,requested_by,run_status,pipeline_version)
        VALUES (gen_random_uuid(),'PIPELINE',claimed.object_id,claimed.requested_by,'QUEUED',999);
        RAISE EXCEPTION 'Unknown pipeline version accepted';
    EXCEPTION WHEN foreign_key_violation THEN NULL;
    END;
END
$test$;
INSERT INTO ca_studio.job_run(run_id,object_type,object_id,requested_by,run_status,pipeline_version)
VALUES ('00000000-0000-0000-0000-000000000096','PIPELINE','00000000-0000-0000-0000-000000000080',
        '00000000-0000-0000-0000-000000000001','QUEUED',2);
DO $test$
DECLARE worker uuid := gen_random_uuid(); claimed record; output jsonb;
BEGIN
    SELECT * INTO claimed FROM ca_studio.c1_pipeline_claim(worker,30);
    output:=jsonb_build_object('id','out','name','Result','path',claimed.run_id||'/output-0',
        'row_count',1,'schema',jsonb_build_object('type','struct','fields','[]'::jsonb));
    BEGIN
        PERFORM ca_studio.c1_pipeline_complete(claimed.run_id,worker,claimed.lease_generation,
            'SUCCEEDED',jsonb_build_object('outputs',jsonb_build_array(output||'{"path":"../bad"}')),NULL);
        RAISE EXCEPTION 'Invalid output accepted';
    EXCEPTION WHEN raise_exception THEN
        IF SQLERRM <> 'PIPELINE_OUTPUT_INVALID' THEN RAISE; END IF;
    END;
    ASSERT (SELECT run_status='RUNNING' FROM ca_studio.job_run WHERE run_id=claimed.run_id);
    ASSERT NOT EXISTS (SELECT 1 FROM ca_studio.pipeline_output WHERE run_id=claimed.run_id);
    ASSERT ca_studio.c1_pipeline_complete(claimed.run_id,worker,claimed.lease_generation,
        'SUCCEEDED',jsonb_build_object('outputs',jsonb_build_array(output)),NULL)='SUCCEEDED';
    ASSERT (SELECT count(*) FROM ca_studio.pipeline_output WHERE run_id=claimed.run_id)=1;
    ASSERT NOT has_table_privilege('coreanalytics_app','ca_studio.pipeline_output','SELECT,INSERT,UPDATE,DELETE');
END
$test$;
