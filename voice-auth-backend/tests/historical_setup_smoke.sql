-- Temporary setup and worker processing; caller wraps in ROLLBACK.
GRANT EXECUTE ON FUNCTION ca_studio.historical_validation_control(uuid,uuid,bigint,uuid,text,text) TO coreanalytics_app;
GRANT EXECUTE ON FUNCTION ca_studio.historical_validation_claim(uuid,integer),
 ca_studio.historical_validation_setup_heartbeat(uuid,bigint,uuid,integer),
 ca_studio.historical_validation_setup_finish(uuid,bigint,uuid,boolean) TO coreanalytics_pipeline_worker;
DO $setup$
DECLARE a uuid:=current_setting('test.validation_reviewer')::uuid; d uuid:=current_setting('test.validation_dataset')::uuid;
 e bigint:=extract(epoch FROM clock_timestamp())::bigint; n uuid:=gen_random_uuid(); secret bytea; payload text; context text;
BEGIN
 INSERT INTO ca_studio.historical_validation_worker_health VALUES(gen_random_uuid(),clock_timestamp());
 SELECT s.secret INTO secret FROM ca_studio_preview.signing_secret s WHERE singleton=1;
 payload:=jsonb_build_object('action','PREPARE','keys',jsonb_build_array('HealthcareID','TransactionNo','SequenceNo'),
          'date_column','TransactionDate','grace_days',0,'reviewer_user_id',a)::text;
 context:=a::text||'|DATASET|'||d::text||'|'||e::text||'|'||n::text;
 PERFORM set_config('test.setup_epoch',e::text,true);PERFORM set_config('test.setup_nonce',n::text,true);
 PERFORM set_config('test.setup_payload',payload,true);PERFORM set_config('test.setup_worker',gen_random_uuid()::text,true);
 PERFORM set_config('test.setup_sig',encode(public.hmac(convert_to('historical-validation-v1|'||context||'|'||payload,'UTF8'),secret,'sha256'),'hex'),true);
END $setup$;
SAVEPOINT unavailable_worker;
DELETE FROM ca_studio.historical_validation_worker_health;
SET SESSION AUTHORIZATION coreanalytics_app;
DO $offline$
DECLARE r jsonb;
BEGIN
 r:=ca_studio.historical_validation_control(current_setting('test.validation_reviewer')::uuid,current_setting('test.validation_dataset')::uuid,
 current_setting('test.setup_epoch')::bigint,current_setting('test.setup_nonce')::uuid,current_setting('test.setup_payload'),current_setting('test.setup_sig'));
 IF r->>'code' IS DISTINCT FROM 'VALIDATION_WORKER_UNAVAILABLE' THEN RAISE EXCEPTION 'offline worker accepted setup: %',r;END IF;
END $offline$;
RESET SESSION AUTHORIZATION;
ROLLBACK TO SAVEPOINT unavailable_worker;
SET SESSION AUTHORIZATION coreanalytics_app;
DO $prepare$
DECLARE r jsonb;
BEGIN
 r:=ca_studio.historical_validation_control(current_setting('test.validation_reviewer')::uuid,current_setting('test.validation_dataset')::uuid,
 current_setting('test.setup_epoch')::bigint,current_setting('test.setup_nonce')::uuid,current_setting('test.setup_payload'),current_setting('test.setup_sig'));
 IF r#>>'{data,state}' IS DISTINCT FROM 'setup_queued' THEN RAISE EXCEPTION 'setup not queued: %',r; END IF;
END $prepare$;
RESET SESSION AUTHORIZATION;
DO $not_active$ BEGIN
 IF EXISTS(SELECT 1 FROM ca_studio.historical_validation_policy WHERE dataset_id=current_setting('test.validation_dataset')::uuid) THEN RAISE EXCEPTION 'policy activated before key check'; END IF;
END $not_active$;
SAVEPOINT baseline_changed;
SET SESSION AUTHORIZATION coreanalytics_pipeline_worker;
DO $claim_old$
DECLARE r jsonb; w uuid:=current_setting('test.setup_worker')::uuid;
BEGIN
 r:=ca_studio.historical_validation_claim(w,300);
 IF r#>>'{data,mode}' IS DISTINCT FROM 'setup' THEN RAISE EXCEPTION 'setup claim failed';END IF;
 PERFORM set_config('test.old_generation',r#>>'{data,generation}',true);
END $claim_old$;
RESET SESSION AUTHORIZATION;
DO $refresh$
DECLARE d uuid:=current_setting('test.validation_dataset')::uuid; snap jsonb:=ca_studio.c1_native_stored_snapshot(d);
 old_run uuid:=(snap->>'run_id')::uuid; new_run uuid:=gen_random_uuid();
BEGIN
 INSERT INTO ca_studio.job_run(run_id,object_type,object_id,requested_by,run_status,pipeline_version,lease_generation,finished_at)
 SELECT new_run,object_type,object_id,requested_by,'SUCCEEDED',pipeline_version,lease_generation,clock_timestamp()+interval '1 second' FROM ca_studio.job_run WHERE run_id=old_run;
 INSERT INTO ca_studio.pipeline_source_snapshot(run_id,dataset_id,lease_generation,protected,authorization_token)
 SELECT new_run,dataset_id,lease_generation,protected,authorization_token FROM ca_studio.pipeline_source_snapshot WHERE run_id=old_run;
 INSERT INTO ca_studio.pipeline_output(output_version_id,run_id,output_node_id,output_name,storage_path,row_count,schema_json)
 SELECT gen_random_uuid(),new_run,'output','new fixture',new_run::text||'/output-0',row_count,schema_json FROM ca_studio.pipeline_output WHERE output_version_id=(snap->>'output_version_id')::uuid;
END $refresh$;
SET SESSION AUTHORIZATION coreanalytics_pipeline_worker;
DO $stale$
BEGIN
 IF ca_studio.historical_validation_setup_finish(current_setting('test.validation_dataset')::uuid,current_setting('test.old_generation')::bigint,current_setting('test.setup_worker')::uuid,true) THEN RAISE EXCEPTION 'stale baseline activated';END IF;
END $stale$;
RESET SESSION AUTHORIZATION;
DO $stale_result$ BEGIN
 IF EXISTS(SELECT 1 FROM ca_studio.historical_validation_policy WHERE dataset_id=current_setting('test.validation_dataset')::uuid)
 OR NOT EXISTS(SELECT 1 FROM ca_studio.historical_validation_setup WHERE dataset_id=current_setting('test.validation_dataset')::uuid AND status='error') THEN RAISE EXCEPTION 'stale setup was not rejected';END IF;
END $stale_result$;
ROLLBACK TO SAVEPOINT baseline_changed;
SAVEPOINT failed_key_check;
SET SESSION AUTHORIZATION coreanalytics_pipeline_worker;
DO $bad_keys$
DECLARE d uuid:=current_setting('test.validation_dataset')::uuid; w uuid:=current_setting('test.setup_worker')::uuid; r jsonb;
BEGIN
 r:=ca_studio.historical_validation_claim(w,300);
 IF ca_studio.historical_validation_setup_finish(d,(r#>>'{data,generation}')::bigint,w,false) THEN RAISE EXCEPTION 'invalid keys activated';END IF;
END $bad_keys$;
RESET SESSION AUTHORIZATION;
DO $bad_key_result$ BEGIN
 IF EXISTS(SELECT 1 FROM ca_studio.historical_validation_policy WHERE dataset_id=current_setting('test.validation_dataset')::uuid)
 OR NOT EXISTS(SELECT 1 FROM ca_studio.historical_validation_setup WHERE dataset_id=current_setting('test.validation_dataset')::uuid AND status='error') THEN RAISE EXCEPTION 'invalid key failure did not preserve original dataset';END IF;
END $bad_key_result$;
ROLLBACK TO SAVEPOINT failed_key_check;
SET SESSION AUTHORIZATION coreanalytics_pipeline_worker;
DO $worker$
DECLARE d uuid:=current_setting('test.validation_dataset')::uuid; w uuid:=current_setting('test.setup_worker')::uuid; r jsonb; g bigint;
BEGIN
 r:=ca_studio.historical_validation_claim(w,300);g:=(r#>>'{data,generation}')::bigint;
 IF r#>>'{data,mode}' IS DISTINCT FROM 'setup' THEN RAISE EXCEPTION 'setup not claimed: %',r;END IF;
 IF ca_studio.historical_validation_setup_finish(d,g,gen_random_uuid(),true) THEN RAISE EXCEPTION 'wrong worker accepted';END IF;
 IF NOT ca_studio.historical_validation_setup_heartbeat(d,g,w,300) THEN RAISE EXCEPTION 'setup heartbeat failed';END IF;
 IF NOT ca_studio.historical_validation_setup_finish(d,g,w,true) THEN RAISE EXCEPTION 'verified setup failed';END IF;
END $worker$;
RESET SESSION AUTHORIZATION;
DO $active$ BEGIN
 IF NOT EXISTS(SELECT 1 FROM ca_studio.historical_validation_policy WHERE dataset_id=current_setting('test.validation_dataset')::uuid) THEN RAISE EXCEPTION 'verified setup did not activate'; END IF;
END $active$;
