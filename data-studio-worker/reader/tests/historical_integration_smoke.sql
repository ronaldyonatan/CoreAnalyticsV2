-- Loaded after the opt-in migration inside a transaction that must roll back.
GRANT EXECUTE ON FUNCTION ca_studio.historical_validation_claim(uuid,integer),
 ca_studio.historical_validation_worker_complete(uuid,uuid,uuid,bigint,uuid,jsonb,uuid,text,bigint,uuid,uuid,bigint) TO coreanalytics_pipeline_worker;
DO $fixture$
DECLARE d uuid:=current_setting('test.validation_dataset')::uuid; u uuid:=current_setting('test.validation_reviewer')::uuid;
 actual jsonb:=ca_studio.c1_native_stored_snapshot(d); existing uuid; old_run uuid:=current_setting('test.old_run')::uuid;
 new_run uuid:=current_setting('test.new_run')::uuid; old_id uuid:=current_setting('test.old_id')::uuid; new_id uuid:=current_setting('test.new_id')::uuid;
 schema_json jsonb:=current_setting('test.schema')::jsonb;
BEGIN
 IF actual IS NULL THEN RAISE EXCEPTION 'fixture baseline unavailable';END IF;
 PERFORM 1 FROM ca_studio.historical_validation_policy WHERE dataset_id=d FOR UPDATE NOWAIT;
 IF EXISTS(SELECT 1 FROM ca_studio.historical_validation_policy WHERE dataset_id=d AND
           (state NOT IN ('ready','pending') OR lease_worker IS NOT NULL)) THEN
   RAISE EXCEPTION 'fixture dataset busy';
 END IF;
 PERFORM set_config('test.audit_start',(SELECT count(*)::text FROM ca_studio.historical_validation_audit WHERE dataset_id=d),true);
 existing:=(actual->>'run_id')::uuid;
 INSERT INTO ca_studio.job_run(run_id,object_type,object_id,requested_by,run_status,pipeline_version,lease_generation,finished_at)
 SELECT old_run,object_type,object_id,requested_by,'SUCCEEDED',pipeline_version,lease_generation,clock_timestamp() FROM ca_studio.job_run WHERE run_id=existing;
 INSERT INTO ca_studio.pipeline_source_snapshot(run_id,dataset_id,lease_generation,protected,authorization_token)
 SELECT old_run,dataset_id,lease_generation,protected,authorization_token FROM ca_studio.pipeline_source_snapshot WHERE run_id=existing;
 -- The fixture is a baseline, not an upstream ingest. Never register it as
 -- a replacement for an existing candidate awaiting the user's decision.
 INSERT INTO ca_studio.historical_validation_materialization(run_id,dataset_id,candidate_output_id)
 SELECT old_run,d,active_output_id FROM ca_studio.historical_validation_policy WHERE dataset_id=d;
 INSERT INTO ca_studio.pipeline_output(output_version_id,run_id,output_node_id,output_name,storage_path,row_count,schema_json)
 VALUES(old_id,old_run,'output','isolated fixture',old_run::text||'/output-0',2,schema_json);
 INSERT INTO ca_studio.historical_validation_policy(dataset_id,key_columns,date_column,reviewer_user_id,active_output_id)
 VALUES(d,ARRAY['id'],'day',u,old_id)
 ON CONFLICT(dataset_id) DO UPDATE SET key_columns=excluded.key_columns,date_column='day',reviewer_user_id=u,
   active_output_id=old_id,candidate_output_id=NULL,state='ready',generation=ca_studio.historical_validation_policy.generation+1;
 INSERT INTO ca_studio.job_run(run_id,object_type,object_id,requested_by,run_status,pipeline_version,lease_generation,finished_at)
 SELECT new_run,object_type,object_id,requested_by,'SUCCEEDED',pipeline_version,lease_generation,clock_timestamp() FROM ca_studio.job_run WHERE run_id=existing;
 INSERT INTO ca_studio.pipeline_source_snapshot(run_id,dataset_id,lease_generation,protected,authorization_token)
 SELECT new_run,dataset_id,lease_generation,protected,authorization_token FROM ca_studio.pipeline_source_snapshot WHERE run_id=existing;
 INSERT INTO ca_studio.pipeline_output(output_version_id,run_id,output_node_id,output_name,storage_path,row_count,schema_json)
 VALUES(new_id,new_run,'output','isolated fixture',new_run::text||'/output-0',3,schema_json);
END $fixture$;
SET SESSION AUTHORIZATION coreanalytics_pipeline_worker;
DO $worker$
DECLARE d uuid:=current_setting('test.validation_dataset')::uuid; old_id uuid:=current_setting('test.old_id')::uuid;
 new_id uuid:=current_setting('test.new_id')::uuid; w uuid:=current_setting('test.worker')::uuid; job jsonb;
BEGIN
 job:=ca_studio.historical_validation_claim(w,300);
 IF job#>>'{data,active,output_version_id}' IS DISTINCT FROM old_id::text OR job#>>'{data,candidate,output_version_id}' IS DISTINCT FROM new_id::text THEN RAISE EXCEPTION 'wrong candidate claimed';END IF;
 -- A stale generation or a different worker must not commit a candidate.
 IF ca_studio.historical_validation_worker_complete(d,old_id,new_id,(job#>>'{data,generation}')::bigint-1,w,
   current_setting('test.counts')::jsonb,current_setting('test.audit_id')::uuid,current_setting('test.audit_sha'),current_setting('test.audit_size')::bigint,
   current_setting('test.review_run')::uuid,current_setting('test.review_id')::uuid,current_setting('test.review_rows')::bigint) THEN RAISE EXCEPTION 'stale generation committed'; END IF;
 IF ca_studio.historical_validation_worker_complete(d,old_id,new_id,(job#>>'{data,generation}')::bigint,gen_random_uuid(),
   current_setting('test.counts')::jsonb,current_setting('test.audit_id')::uuid,current_setting('test.audit_sha'),current_setting('test.audit_size')::bigint,
   current_setting('test.review_run')::uuid,current_setting('test.review_id')::uuid,current_setting('test.review_rows')::bigint) THEN RAISE EXCEPTION 'wrong worker committed'; END IF;
 IF NOT ca_studio.historical_validation_worker_complete(d,old_id,new_id,(job#>>'{data,generation}')::bigint,w,
   current_setting('test.counts')::jsonb,current_setting('test.audit_id')::uuid,current_setting('test.audit_sha'),current_setting('test.audit_size')::bigint,
   current_setting('test.review_run')::uuid,current_setting('test.review_id')::uuid,current_setting('test.review_rows')::bigint) THEN RAISE EXCEPTION 'worker could not publish safe result';END IF;
END $worker$;
RESET SESSION AUTHORIZATION;
DO $new_candidate$
DECLARE d uuid:=current_setting('test.validation_dataset')::uuid; old_run uuid:=current_setting('test.old_run')::uuid;
 new_run uuid:=current_setting('test.newer_run')::uuid; old_candidate uuid:=current_setting('test.new_id')::uuid; g bigint;
BEGIN
 SELECT generation INTO g FROM ca_studio.historical_validation_policy WHERE dataset_id=d;
 PERFORM set_config('test.stale_generation',g::text,true);
 INSERT INTO ca_studio.job_run(run_id,object_type,object_id,requested_by,run_status,pipeline_version,lease_generation,finished_at)
 SELECT new_run,object_type,object_id,requested_by,'SUCCEEDED',pipeline_version,lease_generation,clock_timestamp() FROM ca_studio.job_run WHERE run_id=old_run;
 INSERT INTO ca_studio.pipeline_source_snapshot(run_id,dataset_id,lease_generation,protected,authorization_token)
 SELECT new_run,dataset_id,lease_generation,protected,authorization_token FROM ca_studio.pipeline_source_snapshot WHERE run_id=old_run;
 INSERT INTO ca_studio.pipeline_output(output_version_id,run_id,output_node_id,output_name,storage_path,row_count,schema_json)
 VALUES(current_setting('test.newer_id')::uuid,new_run,'output','newer isolated fixture',new_run::text||'/output-0',4,current_setting('test.schema')::jsonb);
 IF NOT EXISTS(SELECT 1 FROM ca_studio.historical_validation_retired_candidate WHERE output_version_id=old_candidate) THEN RAISE EXCEPTION 'superseded candidate not queued';END IF;
END $new_candidate$;
SET SESSION AUTHORIZATION coreanalytics_pipeline_worker;
DO $worker_again$
DECLARE d uuid:=current_setting('test.validation_dataset')::uuid; old_id uuid:=current_setting('test.review_id')::uuid;
 new_id uuid:=current_setting('test.newer_id')::uuid; w uuid:=current_setting('test.worker')::uuid; job jsonb;
BEGIN
 job:=ca_studio.historical_validation_claim(w,300);
 IF job#>>'{data,active,output_version_id}' IS DISTINCT FROM old_id::text OR job#>>'{data,candidate,output_version_id}' IS DISTINCT FROM new_id::text THEN RAISE EXCEPTION 'replacement compared against wrong baseline';END IF;
 IF NOT ca_studio.historical_validation_worker_complete(d,old_id,new_id,(job#>>'{data,generation}')::bigint,w,
   current_setting('test.second_counts')::jsonb,current_setting('test.second_audit_id')::uuid,current_setting('test.second_audit_sha'),current_setting('test.second_audit_size')::bigint,
   current_setting('test.second_review_run')::uuid,current_setting('test.second_review_id')::uuid,current_setting('test.second_review_rows')::bigint) THEN RAISE EXCEPTION 'replacement publication failed';END IF;
END $worker_again$;
RESET SESSION AUTHORIZATION;
DO $review$
DECLARE d uuid:=current_setting('test.validation_dataset')::uuid; reviewer uuid:=current_setting('test.validation_reviewer')::uuid;
 review_id uuid:=current_setting('test.second_review_id')::uuid; candidate uuid:=current_setting('test.newer_id')::uuid; snapshot jsonb; g bigint;
BEGIN
 snapshot:=ca_studio.c1_native_stored_snapshot(d);
 IF snapshot->>'output_version_id' IS DISTINCT FROM review_id::text THEN RAISE EXCEPTION 'safe review snapshot unavailable';END IF;
 IF ca_studio.c1_pipeline_input_context(reviewer,d,false)#>>'{snapshot,output_version_id}' IS DISTINCT FROM review_id::text THEN RAISE EXCEPTION 'ETL did not use safe snapshot';END IF;
 SELECT generation INTO g FROM ca_studio.historical_validation_policy WHERE dataset_id=d AND state='pending';
 IF ca_studio.historical_validation_decide(d,reviewer,current_setting('test.new_id')::uuid,current_setting('test.stale_generation')::bigint,true) THEN RAISE EXCEPTION 'stale candidate approved';END IF;
 IF (SELECT count(*) FROM ca_studio.historical_validation_audit WHERE dataset_id=d)<>current_setting('test.audit_start')::bigint+2 THEN RAISE EXCEPTION 'comparison history missing';END IF;
 IF NOT ca_studio.historical_validation_decide(d,reviewer,candidate,g,true) THEN RAISE EXCEPTION 'approval failed';END IF;
 snapshot:=ca_studio.c1_native_stored_snapshot(d);
 IF snapshot->>'output_version_id' IS DISTINCT FROM candidate::text THEN RAISE EXCEPTION 'approved candidate unavailable';END IF;
END $review$;
