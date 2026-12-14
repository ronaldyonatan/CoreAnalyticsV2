-- Run only inside a transaction with the migration; always roll back.
-- Set test.validation_dataset and test.validation_reviewer to local fixture UUIDs.
DO $test$
DECLARE d uuid:=current_setting('test.validation_dataset')::uuid; u uuid:=current_setting('test.validation_reviewer')::uuid; baseline jsonb; active uuid; rid1 uuid:=gen_random_uuid(); oid1 uuid:=gen_random_uuid(); rid2 uuid:=gen_random_uuid(); oid2 uuid:=gen_random_uuid(); pol record; ok boolean;
BEGIN
 baseline:=ca_studio.c1_native_stored_snapshot(d); IF baseline IS NULL THEN RAISE EXCEPTION 'missing baseline'; END IF;
 active:=(baseline->>'output_version_id')::uuid;
 INSERT INTO ca_studio.historical_validation_policy(dataset_id,key_columns,date_column,reviewer_user_id,active_output_id) VALUES(d,ARRAY['HealthcareID','TransactionNo','SequenceNo'],'TransactionDate',u,active);
 INSERT INTO ca_studio.job_run(run_id,object_type,object_id,requested_by,run_status,finished_at) VALUES(rid1,'DATASET',d,u,'SUCCEEDED',clock_timestamp());
 INSERT INTO ca_studio.pipeline_output(output_version_id,run_id,output_node_id,output_name,storage_path,row_count,schema_json) VALUES(oid1,rid1,'output','test','output-0',0,'{"type":"struct","fields":[]}');
 SELECT * INTO pol FROM ca_studio.historical_validation_policy WHERE dataset_id=d;
 IF pol.state <> 'checking' OR pol.candidate_output_id<>oid1 OR pol.generation<>1 THEN RAISE EXCEPTION 'candidate not held'; END IF;
 IF ca_studio.c1_native_stored_snapshot(d) IS DISTINCT FROM baseline THEN RAISE EXCEPTION 'active snapshot changed'; END IF;
 BEGIN
  PERFORM ca_studio.historical_validation_complete(d,active,oid1,1,'{"added":"0","changed":0,"removed":0}');
  RAISE EXCEPTION 'invalid counts accepted';
 EXCEPTION WHEN OTHERS THEN IF SQLERRM <> 'VALIDATION_COUNTS_INVALID' THEN RAISE; END IF; END;
 ok:=ca_studio.historical_validation_complete(d,active,oid1,1,'{"added":0,"changed":1,"removed":0}'); IF NOT ok THEN RAISE EXCEPTION 'cannot record comparison'; END IF;
 IF ca_studio.historical_validation_decide(d,gen_random_uuid(),oid1,2,true) THEN RAISE EXCEPTION 'unauthorized decision'; END IF;
 INSERT INTO ca_studio.job_run(run_id,object_type,object_id,requested_by,run_status,finished_at) VALUES(rid2,'DATASET',d,u,'SUCCEEDED',clock_timestamp());
 INSERT INTO ca_studio.pipeline_output(output_version_id,run_id,output_node_id,output_name,storage_path,row_count,schema_json) VALUES(oid2,rid2,'output','test','output-0',0,'{"type":"struct","fields":[]}');
 IF ca_studio.historical_validation_decide(d,u,oid1,2,true) THEN RAISE EXCEPTION 'stale approval succeeded'; END IF;
 IF ca_studio.historical_validation_complete(d,active,oid1,1,'{"added":0,"changed":0,"removed":0}') THEN RAISE EXCEPTION 'stale comparison succeeded'; END IF;
 SELECT * INTO pol FROM ca_studio.historical_validation_policy WHERE dataset_id=d;
 IF pol.generation<>3 OR pol.candidate_output_id<>oid2 OR pol.active_output_id<>active THEN RAISE EXCEPTION 'candidate state invalid'; END IF;
 ok:=ca_studio.historical_validation_complete(d,active,oid2,3,'{"added":0,"changed":1,"removed":0}'); IF NOT ok THEN RAISE EXCEPTION 'second comparison failed'; END IF;
 ok:=ca_studio.historical_validation_decide(d,u,oid2,4,true); IF NOT ok THEN RAISE EXCEPTION 'reviewer decision failed'; END IF;
 SELECT * INTO pol FROM ca_studio.historical_validation_policy WHERE dataset_id=d;
 IF pol.active_output_id<>oid2 OR pol.state<>'ready' OR pol.candidate_output_id IS NOT NULL THEN RAISE EXCEPTION 'approval state invalid'; END IF;
 IF ca_studio.c1_native_stored_snapshot(d) IS NOT NULL THEN RAISE EXCEPTION 'unavailable approved snapshot incorrectly fell back'; END IF;
 IF (SELECT count(*) FROM ca_studio.historical_validation_event WHERE dataset_id=d) <> 5 THEN RAISE EXCEPTION 'validation events missing'; END IF;
 RAISE NOTICE 'active pin, candidate replacement, authorization, stale rejection, fail closed: OK';
END $test$;
