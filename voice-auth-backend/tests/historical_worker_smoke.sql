-- Run only after loading the migration within a transaction; always roll back.
-- Set test.validation_dataset and test.validation_reviewer to local fixture UUIDs.
GRANT EXECUTE ON FUNCTION ca_studio.historical_validation_claim(uuid,integer),
 ca_studio.historical_validation_retire_claim(uuid),
 ca_studio.historical_validation_retire_finish(uuid,uuid),
 ca_studio.historical_validation_heartbeat(uuid,uuid,bigint,uuid,integer),
 ca_studio.historical_validation_worker_fail(uuid,uuid,bigint,uuid),
 ca_studio.historical_validation_worker_complete(uuid,uuid,uuid,bigint,uuid,jsonb,uuid,text,bigint,uuid,uuid,bigint) TO coreanalytics_pipeline_worker;
DO $setup$
DECLARE d uuid:=current_setting('test.validation_dataset')::uuid; u uuid:=current_setting('test.validation_reviewer')::uuid;
 base jsonb; old_run uuid; new_run uuid:=gen_random_uuid(); candidate uuid:=gen_random_uuid(); worker1 uuid:=gen_random_uuid(); worker2 uuid:=gen_random_uuid();
BEGIN
 base:=ca_studio.c1_native_stored_snapshot(d);IF base IS NULL THEN RAISE EXCEPTION 'missing baseline';END IF;
 old_run:=(base->>'run_id')::uuid;
 INSERT INTO ca_studio.historical_validation_policy(dataset_id,key_columns,date_column,reviewer_user_id,active_output_id)
 VALUES(d,ARRAY['HealthcareID','TransactionNo','SequenceNo'],'TransactionDate',u,(base->>'output_version_id')::uuid);
 INSERT INTO ca_studio.job_run(run_id,object_type,object_id,requested_by,run_status,pipeline_version,lease_generation,finished_at)
 SELECT new_run,object_type,object_id,requested_by,'SUCCEEDED',pipeline_version,lease_generation,clock_timestamp() FROM ca_studio.job_run WHERE run_id=old_run;
 INSERT INTO ca_studio.pipeline_source_snapshot(run_id,dataset_id,lease_generation,protected,authorization_token)
 SELECT new_run,dataset_id,lease_generation,protected,authorization_token FROM ca_studio.pipeline_source_snapshot WHERE run_id=old_run;
 INSERT INTO ca_studio.pipeline_output(output_version_id,run_id,output_node_id,output_name,storage_path,row_count,schema_json)
 SELECT candidate,new_run,'output','fixture','output-0',row_count,schema_json FROM ca_studio.pipeline_output WHERE output_version_id=(base->>'output_version_id')::uuid;
 INSERT INTO ca_studio.pipeline_output_source_snapshot(run_id,output_version_id,lease_generation,authorization_token)
 VALUES(old_run,candidate,1,repeat('a',64));
 PERFORM set_config('test.active',base->>'output_version_id',true);PERFORM set_config('test.old_run',old_run::text,true);
 PERFORM set_config('test.candidate1',candidate::text,true);PERFORM set_config('test.worker1',worker1::text,true);PERFORM set_config('test.worker2',worker2::text,true);
END $setup$;
SET SESSION AUTHORIZATION coreanalytics_pipeline_worker;
DO $claim$
DECLARE w uuid:=current_setting('test.worker1')::uuid; result jsonb;
BEGIN
 result:=ca_studio.historical_validation_claim(w,300);
 IF result#>>'{data,candidate,output_version_id}' IS DISTINCT FROM current_setting('test.candidate1') OR (result#>>'{data,generation}')::bigint<>1 THEN RAISE EXCEPTION 'claim failed: %',result;END IF;
 IF ca_studio.historical_validation_heartbeat(current_setting('test.validation_dataset')::uuid,current_setting('test.candidate1')::uuid,1,gen_random_uuid(),300) THEN RAISE EXCEPTION 'foreign worker heartbeat accepted';END IF;
END $claim$;
RESET SESSION AUTHORIZATION;
DO $next$
DECLARE d uuid:=current_setting('test.validation_dataset')::uuid;old_run uuid:=current_setting('test.old_run')::uuid; new_run uuid:=gen_random_uuid(); candidate uuid:=gen_random_uuid();
BEGIN
 INSERT INTO ca_studio.job_run(run_id,object_type,object_id,requested_by,run_status,pipeline_version,lease_generation,finished_at)
 SELECT new_run,object_type,object_id,requested_by,'SUCCEEDED',pipeline_version,lease_generation,clock_timestamp() FROM ca_studio.job_run WHERE run_id=old_run;
 INSERT INTO ca_studio.pipeline_source_snapshot(run_id,dataset_id,lease_generation,protected,authorization_token)
 SELECT new_run,dataset_id,lease_generation,protected,authorization_token FROM ca_studio.pipeline_source_snapshot WHERE run_id=old_run;
 INSERT INTO ca_studio.pipeline_output(output_version_id,run_id,output_node_id,output_name,storage_path,row_count,schema_json)
 SELECT candidate,new_run,'output','fixture2','output-0',row_count,schema_json FROM ca_studio.pipeline_output WHERE output_version_id=current_setting('test.active')::uuid;
 UPDATE ca_studio.historical_validation_retired_candidate SET not_before=clock_timestamp()-interval '1 second' WHERE output_version_id=current_setting('test.candidate1')::uuid;
 UPDATE ca_studio.pipeline_output SET storage_path=run_id::text||'/output-0' WHERE output_version_id=current_setting('test.candidate1')::uuid;
 PERFORM set_config('test.candidate2',candidate::text,true);
 PERFORM set_config('test.candidate2_run',new_run::text,true);
END $next$;
DO $pin_guard$
BEGIN
 BEGIN
  INSERT INTO ca_studio.pipeline_output_source_snapshot(run_id,output_version_id,lease_generation,authorization_token)
  VALUES(current_setting('test.candidate2_run')::uuid,current_setting('test.candidate1')::uuid,1,repeat('a',64));
  RAISE EXCEPTION 'retired candidate accepted a new pin';
 EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'VALIDATION_CANDIDATE_RETIRED' THEN RAISE; END IF;
 END;
END $pin_guard$;
SET SESSION AUTHORIZATION coreanalytics_pipeline_worker;
DO $existing_pin$
DECLARE r jsonb;
BEGIN
 r:=ca_studio.historical_validation_retire_claim(current_setting('test.worker1')::uuid);
 IF r->'data' IS DISTINCT FROM 'null'::jsonb THEN RAISE EXCEPTION 'pinned output eligible for retirement';END IF;
END $existing_pin$;
RESET SESSION AUTHORIZATION;
DELETE FROM ca_studio.pipeline_output_source_snapshot WHERE run_id=current_setting('test.old_run')::uuid AND output_version_id=current_setting('test.candidate1')::uuid;
SET SESSION AUTHORIZATION coreanalytics_pipeline_worker;
DO $complete$
DECLARE d uuid:=current_setting('test.validation_dataset')::uuid; active uuid:=current_setting('test.active')::uuid; c1 uuid:=current_setting('test.candidate1')::uuid; c2 uuid:=current_setting('test.candidate2')::uuid; w1 uuid:=current_setting('test.worker1')::uuid; w2 uuid:=current_setting('test.worker2')::uuid; r jsonb;
BEGIN
 r:=ca_studio.historical_validation_retire_claim(w1);
 IF r#>>'{data,output_version_id}' IS DISTINCT FROM c1::text THEN RAISE EXCEPTION 'superseded candidate not eligible';END IF;
 IF ca_studio.historical_validation_retire_finish(gen_random_uuid(),c1) THEN RAISE EXCEPTION 'wrong worker retired candidate';END IF;
 IF NOT ca_studio.historical_validation_retire_finish(w1,c1) THEN RAISE EXCEPTION 'retirement not recorded';END IF;
 r:=ca_studio.historical_validation_retire_claim(w1);
 IF r->'data' IS DISTINCT FROM 'null'::jsonb THEN RAISE EXCEPTION 'active candidate eligible for retirement';END IF;
 IF ca_studio.historical_validation_worker_complete(d,active,c1,1,w1,'{"added":0,"removed":0,"changed":0}',gen_random_uuid(),repeat('a',64),100,gen_random_uuid(),gen_random_uuid(),1) THEN RAISE EXCEPTION 'stale worker completed';END IF;
 IF ca_studio.historical_validation_heartbeat(d,c1,1,w1,300) THEN RAISE EXCEPTION 'stale worker heartbeat accepted';END IF;
 r:=ca_studio.historical_validation_claim(w2,300);
 IF r#>>'{data,candidate,output_version_id}' IS DISTINCT FROM c2::text OR (r#>>'{data,generation}')::bigint<>2 THEN RAISE EXCEPTION 'replacement claim failed: %',r;END IF;
 IF NOT ca_studio.historical_validation_heartbeat(d,c2,2,w2,300) THEN RAISE EXCEPTION 'valid heartbeat rejected';END IF;
 IF ca_studio.historical_validation_worker_complete(d,active,c2,2,w2,'{"added":0,"removed":0,"changed":1}',gen_random_uuid(),'invalid',100,gen_random_uuid(),gen_random_uuid(),1) THEN RAISE EXCEPTION 'invalid receipt accepted';END IF;
 IF NOT ca_studio.historical_validation_worker_complete(d,active,c2,2,w2,'{"added":0,"removed":0,"changed":1}',gen_random_uuid(),repeat('b',64),100,gen_random_uuid(),gen_random_uuid(),1) THEN RAISE EXCEPTION 'valid worker failed';END IF;
 RAISE NOTICE 'claim, heartbeat, candidate replacement, stale worker rejection: OK';
END $complete$;
RESET SESSION AUTHORIZATION;
DO $hybrid$
DECLARE d uuid:=current_setting('test.validation_dataset')::uuid; snap jsonb; current_active uuid; ctx jsonb;
BEGIN
 SELECT active_output_id INTO current_active FROM ca_studio.historical_validation_policy WHERE dataset_id=d;
 snap:=ca_studio.c1_native_stored_snapshot(d);
 IF current_active=current_setting('test.active')::uuid OR snap->>'output_version_id'<>current_active::text THEN RAISE EXCEPTION 'review snapshot not published';END IF;
 ctx:=ca_studio.c1_pipeline_input_context(current_setting('test.validation_reviewer')::uuid,d,false);
 IF ctx#>>'{snapshot,output_version_id}' IS DISTINCT FROM current_active::text THEN RAISE EXCEPTION 'ETL not bound to review snapshot';END IF;
 PERFORM set_config('test.review_active',current_active::text,true);
END $hybrid$;
SAVEPOINT approval_test;
DO $approve$
DECLARE d uuid:=current_setting('test.validation_dataset')::uuid; u uuid:=current_setting('test.validation_reviewer')::uuid;
 c uuid:=current_setting('test.candidate2')::uuid; gen bigint; snap jsonb;
BEGIN
 SELECT generation INTO gen FROM ca_studio.historical_validation_policy WHERE dataset_id=d;
 IF ca_studio.historical_validation_decide(d,gen_random_uuid(),c,gen,true) THEN RAISE EXCEPTION 'non-PIC decision accepted';END IF;
 IF NOT ca_studio.historical_validation_decide(d,u,c,gen,true) THEN RAISE EXCEPTION 'PIC approval rejected';END IF;
 snap:=ca_studio.c1_native_stored_snapshot(d);
 IF snap->>'output_version_id' IS DISTINCT FROM c::text THEN RAISE EXCEPTION 'approved candidate not published';END IF;
 IF ca_studio.historical_validation_decide(d,u,c,gen,true) THEN RAISE EXCEPTION 'stale decision accepted';END IF;
END $approve$;
ROLLBACK TO SAVEPOINT approval_test;
SAVEPOINT rejection_test;
DO $reject$
DECLARE d uuid:=current_setting('test.validation_dataset')::uuid; u uuid:=current_setting('test.validation_reviewer')::uuid;
 c uuid:=current_setting('test.candidate2')::uuid; gen bigint; snap jsonb;
BEGIN
 SELECT generation INTO gen FROM ca_studio.historical_validation_policy WHERE dataset_id=d;
 IF NOT ca_studio.historical_validation_decide(d,u,c,gen,false) THEN RAISE EXCEPTION 'PIC rejection rejected';END IF;
 snap:=ca_studio.c1_native_stored_snapshot(d);
 IF snap->>'output_version_id' IS DISTINCT FROM current_setting('test.review_active') THEN RAISE EXCEPTION 'rejection lost fresh safe rows';END IF;
END $reject$;
ROLLBACK TO SAVEPOINT rejection_test;
DO $receipt$
BEGIN
 IF (SELECT count(*) FROM ca_studio.historical_validation_audit WHERE dataset_id=current_setting('test.validation_dataset')::uuid AND comparison_generation=2 AND sha256=repeat('b',64)) <> 1 THEN
   RAISE EXCEPTION 'receipt missing or stale receipt persisted';
 END IF;
END $receipt$;
DO $failed_setup$
DECLARE d uuid:=current_setting('test.validation_dataset')::uuid; old_run uuid:=current_setting('test.old_run')::uuid; new_run uuid:=gen_random_uuid(); candidate uuid:=gen_random_uuid();
BEGIN
 INSERT INTO ca_studio.job_run(run_id,object_type,object_id,requested_by,run_status,pipeline_version,lease_generation,finished_at)
 SELECT new_run,object_type,object_id,requested_by,'SUCCEEDED',pipeline_version,lease_generation,clock_timestamp() FROM ca_studio.job_run WHERE run_id=old_run;
 INSERT INTO ca_studio.pipeline_source_snapshot(run_id,dataset_id,lease_generation,protected,authorization_token)
 SELECT new_run,dataset_id,lease_generation,protected,authorization_token FROM ca_studio.pipeline_source_snapshot WHERE run_id=old_run;
 INSERT INTO ca_studio.pipeline_output(output_version_id,run_id,output_node_id,output_name,storage_path,row_count,schema_json)
 SELECT candidate,new_run,'output','fixture3','output-0',row_count,schema_json FROM ca_studio.pipeline_output WHERE output_version_id=current_setting('test.active')::uuid;
 PERFORM set_config('test.candidate3',candidate::text,true);
END $failed_setup$;
SET SESSION AUTHORIZATION coreanalytics_pipeline_worker;
DO $failed$
DECLARE d uuid:=current_setting('test.validation_dataset')::uuid; c uuid:=current_setting('test.candidate3')::uuid; w uuid:=gen_random_uuid(); r jsonb; g bigint;
BEGIN
 r:=ca_studio.historical_validation_claim(w,300);g:=(r#>>'{data,generation}')::bigint;
 IF ca_studio.historical_validation_worker_fail(d,c,g,gen_random_uuid()) THEN RAISE EXCEPTION 'foreign worker marked failure';END IF;
 IF NOT ca_studio.historical_validation_worker_fail(d,c,g,w) THEN RAISE EXCEPTION 'worker failure not recorded';END IF;
END $failed$;
RESET SESSION AUTHORIZATION;
DO $fail_check$
BEGIN
 IF NOT EXISTS (SELECT 1 FROM ca_studio.historical_validation_policy WHERE dataset_id=current_setting('test.validation_dataset')::uuid AND state='error' AND active_output_id=current_setting('test.review_active')::uuid)
 OR NOT EXISTS (SELECT 1 FROM ca_studio.historical_validation_event WHERE dataset_id=current_setting('test.validation_dataset')::uuid AND action='ERROR') THEN RAISE EXCEPTION 'failure did not preserve baseline';END IF;
END $fail_check$;
