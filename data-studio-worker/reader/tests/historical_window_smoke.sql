-- Executed only in the rollback transaction of test-local-historical-integration.py.
DO $$
DECLARE d uuid:=current_setting('test.validation_dataset')::uuid;
        actor uuid:=current_setting('test.validation_reviewer')::uuid;
BEGIN
 IF EXISTS(SELECT 1 FROM ca_studio.job_run WHERE run_status IN ('RUNNING','QUEUED')) THEN RAISE EXCEPTION 'queue busy'; END IF;
 IF ca_studio.forensic_next('weekly','2026-12-16 01:00:00+07') <> '2026-12-20 02:00:00+07'::timestamptz
   OR ca_studio.forensic_next('daily','2026-12-16 01:00:00+07') <> '2026-12-17 01:00:00+07'::timestamptz
   THEN RAISE EXCEPTION 'wrong slot'; END IF;
 INSERT INTO ca_studio.forensic_window_schedule(dataset_id,owner_id,enabled,next_daily,next_weekly)
 VALUES(d,actor,true,NULL,now()+interval '1 day')
 ON CONFLICT(dataset_id) DO UPDATE SET owner_id=actor,enabled=true,next_daily=excluded.next_daily,next_weekly=excluded.next_weekly;
 INSERT INTO ca_studio.dataset_refresh_config(dataset_id,mode,days,date_column,key_columns,updated_by)
 VALUES(d,'INCREMENTAL',3,'day',ARRAY['id'],actor);
 INSERT INTO ca_studio.job_run(run_id,object_type,object_id,requested_by,run_status,request_id,pipeline_version)
 SELECT gen_random_uuid(),'DATASET',d,actor,'QUEUED',gen_random_uuid(),
   (ca_studio.c1_pipeline_input_context(actor,d,true)->>'dataset_version')::integer;
END $$;
SET SESSION AUTHORIZATION coreanalytics_pipeline_worker;
DO $$
DECLARE d uuid:=current_setting('test.validation_dataset')::uuid; w uuid:=gen_random_uuid();
    job record; r uuid; plan jsonb; g bigint; manifest jsonb; candidate uuid;
BEGIN
 IF ca_studio.forensic_tick() IS NOT NULL THEN RAISE EXCEPTION 'duplicate daily timer'; END IF;
 SELECT * INTO STRICT job FROM ca_studio.c1_pipeline_claim(w,120,true);
 r:=job.run_id;
 g:=job.lease_generation;
 IF job.run_id IS DISTINCT FROM r OR job.object_id<>d THEN RAISE EXCEPTION 'invalid window claim'; END IF;
 IF EXISTS(SELECT 1 FROM ca_studio.c1_pipeline_claim(gen_random_uuid(),120,true)) THEN RAISE EXCEPTION 'double claim'; END IF;
 IF ca_studio.c1_pipeline_direct_source(r,w,g,d)->>'success' IS DISTINCT FROM 'true' THEN RAISE EXCEPTION 'source denied'; END IF;
 plan:=ca_studio.forensic_window_step(r,w,g,'plan');
 IF plan->>'kind' IS DISTINCT FROM 'daily' OR plan->>'days' IS DISTINCT FROM '3' OR plan#>>'{baseline,output_version_id}' IS DISTINCT FROM current_setting('test.newer_id')
    THEN RAISE EXCEPTION 'wrong baseline'; END IF;
 manifest:=jsonb_build_object('window','{"prior_rows":1,"missing":0,"window_rows":1}'::jsonb,'outputs',jsonb_build_array(jsonb_build_object('id','output','name','fixture',
    'path',r::text||'/output-0','row_count',4,'schema',current_setting('test.schema')::jsonb)));
 BEGIN
    PERFORM ca_studio.c1_pipeline_complete(r,w,g,'SUCCEEDED',manifest,NULL);
    RAISE EXCEPTION 'bypassed merge gate';
 EXCEPTION WHEN raise_exception THEN IF SQLERRM<>'WINDOW_PUBLICATION_INVALID' THEN RAISE; END IF; END;
 PERFORM ca_studio.forensic_window_step(r,w,g,'chunk',1,1);
 BEGIN
    PERFORM ca_studio.forensic_window_step(r,w,g,'publish',1,1,jsonb_set(manifest,'{outputs,0,row_count}','1'));
    RAISE EXCEPTION 'partial candidate accepted';
 EXCEPTION WHEN raise_exception THEN IF SQLERRM<>'WINDOW_PUBLICATION_INVALID' THEN RAISE; END IF; END;
 PERFORM set_config('test.window_run',r::text,true);
 PERFORM set_config('test.window_worker',w::text,true);
 PERFORM set_config('test.window_lease',g::text,true);
 PERFORM set_config('test.window_manifest',manifest::text,true);
END $$;
RESET SESSION AUTHORIZATION;
SAVEPOINT simulate_expiry;
UPDATE ca_studio.job_run SET lease_expires_at=clock_timestamp()-interval '1 second' WHERE run_id=current_setting('test.window_run')::uuid;
SET SESSION AUTHORIZATION coreanalytics_pipeline_worker;
DO $$
BEGIN
 PERFORM ca_studio.forensic_window_step(current_setting('test.window_run')::uuid,current_setting('test.window_worker')::uuid,
     current_setting('test.window_lease')::bigint,'publish',1,1,current_setting('test.window_manifest')::jsonb);
 RAISE EXCEPTION 'expired lease accepted';
EXCEPTION WHEN raise_exception THEN IF SQLERRM<>'PIPELINE_LEASE_LOST' THEN RAISE; END IF;
END $$;
RESET SESSION AUTHORIZATION;
ROLLBACK TO simulate_expiry;
SAVEPOINT simulate_change;
UPDATE ca_studio.historical_validation_policy SET generation=generation+1 WHERE dataset_id=current_setting('test.validation_dataset')::uuid;
SET SESSION AUTHORIZATION coreanalytics_pipeline_worker;
DO $$
BEGIN
 PERFORM ca_studio.forensic_window_step(current_setting('test.window_run')::uuid,current_setting('test.window_worker')::uuid,
     current_setting('test.window_lease')::bigint,'publish',1,1,current_setting('test.window_manifest')::jsonb);
 RAISE EXCEPTION 'new generation overwritten';
EXCEPTION WHEN raise_exception THEN IF SQLERRM<>'WINDOW_BASELINE_CHANGED' THEN RAISE; END IF;
END $$;
RESET SESSION AUTHORIZATION;
ROLLBACK TO simulate_change;
SAVEPOINT simulate_missing;
SET SESSION AUTHORIZATION coreanalytics_pipeline_worker;
DO $$
DECLARE candidate uuid; job jsonb; w uuid:=gen_random_uuid();
BEGIN
 candidate:=(ca_studio.forensic_window_step(current_setting('test.window_run')::uuid,current_setting('test.window_worker')::uuid,
     current_setting('test.window_lease')::bigint,'publish',1,1,jsonb_set(current_setting('test.window_manifest')::jsonb,'{window,missing}','1'))#>>'{}')::uuid;
 job:=ca_studio.historical_validation_claim(w,300);
 BEGIN
   PERFORM ca_studio.historical_validation_worker_complete(current_setting('test.validation_dataset')::uuid,
     current_setting('test.newer_id')::uuid,candidate,(job#>>'{data,generation}')::bigint,w,
     '{"added":0,"removed":0,"changed":0}',gen_random_uuid(),repeat('b',64),100,gen_random_uuid(),gen_random_uuid(),0);
   RAISE EXCEPTION 'missing rows bypassed review';
 EXCEPTION WHEN raise_exception THEN IF SQLERRM<>'WINDOW_REVIEW_REQUIRED' THEN RAISE; END IF; END;
 BEGIN
   PERFORM ca_studio.historical_validation_worker_complete(current_setting('test.validation_dataset')::uuid,
     current_setting('test.newer_id')::uuid,candidate,(job#>>'{data,generation}')::bigint,w,
     '{"added":0,"removed":1,"changed":0}',gen_random_uuid(),repeat('c',64),100,gen_random_uuid(),gen_random_uuid(),1);
   RAISE EXCEPTION 'truncated review copy accepted';
 EXCEPTION WHEN raise_exception THEN IF SQLERRM<>'WINDOW_REVIEW_INVALID' THEN RAISE; END IF; END;
END $$;
RESET SESSION AUTHORIZATION;
DO $$
BEGIN
 IF ca_studio.c1_native_stored_snapshot(current_setting('test.validation_dataset')::uuid)->>'output_version_id'
    IS DISTINCT FROM current_setting('test.newer_id') THEN RAISE EXCEPTION 'incorrect promotion'; END IF;
END $$;
SET SESSION AUTHORIZATION coreanalytics_pipeline_worker;
DO $$
DECLARE d uuid:=current_setting('test.validation_dataset')::uuid; w uuid:=gen_random_uuid(); job jsonb;
BEGIN
 IF ca_studio.historical_validation_claim(w,300)->'data' IS DISTINCT FROM 'null'::jsonb THEN
    RAISE EXCEPTION 'concurrent forensic claim accepted'; END IF;
END $$;
RESET SESSION AUTHORIZATION;
UPDATE ca_studio.historical_validation_policy SET lease_expires_at=clock_timestamp()-interval '1 second'
 WHERE dataset_id=current_setting('test.validation_dataset')::uuid;
SELECT set_config('test.expired_worker',lease_worker::text,true) FROM ca_studio.historical_validation_policy
 WHERE dataset_id=current_setting('test.validation_dataset')::uuid;
SET SESSION AUTHORIZATION coreanalytics_pipeline_worker;
DO $$
DECLARE d uuid:=current_setting('test.validation_dataset')::uuid; w uuid:=gen_random_uuid(); job jsonb; c uuid; g bigint;
BEGIN
 job:=ca_studio.historical_validation_claim(w,300);
 c:=(job#>>'{data,candidate,output_version_id}')::uuid; g:=(job#>>'{data,generation}')::bigint;
 IF c IS NULL OR ca_studio.historical_validation_worker_complete(d,current_setting('test.newer_id')::uuid,c,g,
    current_setting('test.expired_worker')::uuid,'{"added":0,"removed":1,"changed":0}',gen_random_uuid(),
    repeat('c',64),100,gen_random_uuid(),gen_random_uuid(),5) THEN RAISE EXCEPTION 'expired worker could publish'; END IF;
 IF NOT ca_studio.historical_validation_worker_complete(d,current_setting('test.newer_id')::uuid,c,g,w,
    '{"added":0,"removed":1,"changed":0}',gen_random_uuid(),repeat('d',64),100,gen_random_uuid(),gen_random_uuid(),5)
    THEN RAISE EXCEPTION 'protected review failed'; END IF;
END $$;
RESET SESSION AUTHORIZATION;
DO $$
DECLARE d uuid:=current_setting('test.validation_dataset')::uuid;
BEGIN
 IF (ca_studio.c1_native_stored_snapshot(d)->>'row_count')::bigint IS DISTINCT FROM 5
    THEN RAISE EXCEPTION 'pending review was not protected'; END IF;
END $$;
SELECT set_config('test.pending_id',candidate_output_id::text,true),
       set_config('test.pending_generation',generation::text,true),
       set_config('test.pending_active',active_output_id::text,true)
 FROM ca_studio.historical_validation_policy WHERE dataset_id=current_setting('test.validation_dataset')::uuid AND state='pending';
SAVEPOINT scheduled_pending;
UPDATE ca_studio.forensic_window_schedule SET next_weekly=clock_timestamp()-interval '1 minute'
 WHERE dataset_id=current_setting('test.validation_dataset')::uuid;
SET SESSION AUTHORIZATION coreanalytics_pipeline_worker;
SELECT set_config('test.next_forensic',ca_studio.forensic_tick()::text,true);
RESET SESSION AUTHORIZATION;
DO $$
BEGIN
 IF NOT EXISTS(SELECT 1 FROM ca_studio.forensic_window_run WHERE run_id=current_setting('test.next_forensic')::uuid
      AND pending_input=current_setting('test.pending_id')::uuid AND NOT via_dataset)
    THEN RAISE EXCEPTION 'forensic timer skipped pending candidate'; END IF;
END $$;
ROLLBACK TO scheduled_pending;
-- Run the native Dataset Scheduler while an older historical deletion is on hold.
DO $$
DECLARE s uuid:=gen_random_uuid(); u uuid:=current_setting('test.validation_reviewer')::uuid;
BEGIN
 INSERT INTO ca_studio.object_catalog(object_type,object_id,object_name,object_status,created_by)
 VALUES('SCHEDULE',s,'window fixture','NATIVE_SCHEDULE',u);
 INSERT INTO ca_studio.object_owner(object_type,object_id,owner_user_id) VALUES('SCHEDULE',s,u);
 INSERT INTO ca_studio.scheduler_state(schedule_id,target_type,target_id,schedule_definition,enabled,next_fire_at)
 VALUES(s,'DATASET',current_setting('test.validation_dataset')::uuid,'{"frequency":"DAILY","time_of_day":"01:00"}',true,now()-interval '1 minute');
END $$;
SET SESSION AUTHORIZATION coreanalytics_pipeline_worker;
DO $$
DECLARE d uuid:=current_setting('test.validation_dataset')::uuid; w uuid:=gen_random_uuid();
    job record; r uuid; plan jsonb; g bigint; manifest jsonb; candidate uuid; validation jsonb; dispatch jsonb;
BEGIN
 dispatch:=ca_studio.c1_native_schedule_tick();
 r:=(dispatch->>'run_id')::uuid;
 IF r IS NULL THEN RAISE EXCEPTION 'native schedule failed %', dispatch->>'result'; END IF;
 SELECT * INTO job FROM ca_studio.c1_pipeline_claim(w,120,true);
 g:=job.lease_generation;
 IF job.run_id IS DISTINCT FROM r OR job.object_id<>d THEN RAISE EXCEPTION 'invalid native claim'; END IF;
 IF ca_studio.c1_pipeline_direct_source(r,w,g,d)->>'success' IS DISTINCT FROM 'true' THEN RAISE EXCEPTION 'native source denied'; END IF;
 plan:=ca_studio.forensic_window_step(r,w,g,'plan');
 IF plan->>'kind' IS DISTINCT FROM 'daily' OR plan#>>'{baseline,output_version_id}' IS DISTINCT FROM current_setting('test.pending_active')
    OR plan#>>'{pending_input,output_version_id}' IS DISTINCT FROM current_setting('test.pending_id')
    THEN RAISE EXCEPTION 'dataset refresh did not pin all inputs'; END IF;
 PERFORM ca_studio.forensic_window_step(r,w,g,'chunk',1,2);
 manifest:=jsonb_build_object('window','{"prior_rows":1,"missing":0,"window_rows":2,"review_missing":1}'::jsonb,
     'outputs',jsonb_build_array(jsonb_build_object('id','output','name','fixture','path',r::text||'/output-0',
     'row_count',5,'schema',current_setting('test.schema')::jsonb)));
 candidate:=(ca_studio.forensic_window_step(r,w,g,'publish',1,2,manifest)#>>'{}')::uuid;
 validation:=ca_studio.historical_validation_claim(w,300);
 BEGIN
   PERFORM ca_studio.historical_validation_worker_complete(d,current_setting('test.pending_active')::uuid,candidate,
       (validation#>>'{data,generation}')::bigint,w,'{"added":0,"removed":0,"changed":0}',gen_random_uuid(),
       repeat('e',64),100,gen_random_uuid(),gen_random_uuid(),0);
   RAISE EXCEPTION 'carried deletion bypassed review';
 EXCEPTION WHEN raise_exception THEN IF SQLERRM<>'WINDOW_REVIEW_REQUIRED' THEN RAISE; END IF; END;
 IF NOT ca_studio.historical_validation_worker_complete(d,current_setting('test.pending_active')::uuid,candidate,
       (validation#>>'{data,generation}')::bigint,w,'{"added":0,"removed":1,"changed":0}',gen_random_uuid(),
       repeat('e',64),100,gen_random_uuid(),gen_random_uuid(),6) THEN RAISE EXCEPTION 'second review failed'; END IF;
 PERFORM set_config('test.dataset_run',r::text,true);
END $$;
RESET SESSION AUTHORIZATION;
DO $$
DECLARE d uuid:=current_setting('test.validation_dataset')::uuid;
BEGIN
 IF (ca_studio.c1_native_stored_snapshot(d)->>'row_count')::bigint IS DISTINCT FROM 6
    OR NOT EXISTS(SELECT 1 FROM ca_studio.historical_validation_policy WHERE dataset_id=d AND state='pending'
         AND candidate_output_id<>current_setting('test.pending_id')::uuid)
    OR NOT EXISTS(SELECT 1 FROM ca_studio.forensic_window_run WHERE run_id=current_setting('test.dataset_run')::uuid
         AND via_dataset AND NOT manual AND source_rows=2)
    OR ca_studio.historical_validation_decide(d,current_setting('test.validation_reviewer')::uuid,
         current_setting('test.pending_id')::uuid,current_setting('test.pending_generation')::bigint,true)
    THEN RAISE EXCEPTION 'new data or pending history was lost'; END IF;
END $$;
SAVEPOINT decide_latest;
DO $$
DECLARE d uuid:=current_setting('test.validation_dataset')::uuid; pol ca_studio.historical_validation_policy%ROWTYPE;
BEGIN
 SELECT * INTO STRICT pol FROM ca_studio.historical_validation_policy WHERE dataset_id=d;
 IF NOT ca_studio.historical_validation_decide(d,pol.reviewer_user_id,pol.candidate_output_id,pol.generation,false)
    THEN RAISE EXCEPTION 'latest rejection failed'; END IF;
 IF ca_studio.c1_native_stored_snapshot(d)->>'output_version_id' IS DISTINCT FROM pol.active_output_id::text
    THEN RAISE EXCEPTION 'rejection lost new data'; END IF;
END $$;
ROLLBACK TO decide_latest;
DO $$
DECLARE d uuid:=current_setting('test.validation_dataset')::uuid; pol ca_studio.historical_validation_policy%ROWTYPE;
BEGIN
 SELECT * INTO STRICT pol FROM ca_studio.historical_validation_policy WHERE dataset_id=d;
 IF NOT ca_studio.historical_validation_decide(d,pol.reviewer_user_id,pol.candidate_output_id,pol.generation,true)
    THEN RAISE EXCEPTION 'latest approval failed'; END IF;
 IF ca_studio.c1_native_stored_snapshot(d)->>'output_version_id' IS DISTINCT FROM pol.candidate_output_id::text
    OR ca_studio.c1_pipeline_input_context(pol.reviewer_user_id,d,false)#>>'{snapshot,output_version_id}'
         IS DISTINCT FROM pol.candidate_output_id::text
    THEN RAISE EXCEPTION 'approval did not promote latest merged candidate'; END IF;
 -- Manual dataset refresh has no schedule_dispatch and remains incremental when the timer is paused.
 UPDATE ca_studio.forensic_window_schedule SET enabled=false,next_daily=NULL,next_weekly=NULL WHERE dataset_id=d;
 INSERT INTO ca_studio.job_run(run_id,object_type,object_id,requested_by,run_status,request_id,pipeline_version)
 SELECT gen_random_uuid(),object_type,object_id,requested_by,'QUEUED',gen_random_uuid(),pipeline_version
 FROM ca_studio.job_run WHERE run_id=current_setting('test.dataset_run')::uuid;
END $$;
SET SESSION AUTHORIZATION coreanalytics_pipeline_worker;
DO $$
DECLARE d uuid:=current_setting('test.validation_dataset')::uuid; w uuid:=gen_random_uuid(); job record; plan jsonb;
BEGIN
 SELECT * INTO STRICT job FROM ca_studio.c1_pipeline_claim(w,120,true);
 IF job.object_id<>d OR ca_studio.c1_pipeline_direct_source(job.run_id,w,job.lease_generation,d)->>'success'
    IS DISTINCT FROM 'true' THEN RAISE EXCEPTION 'manual source denied'; END IF;
 plan:=ca_studio.forensic_window_step(job.run_id,w,job.lease_generation,'plan');
 IF plan->>'kind' IS DISTINCT FROM 'daily' OR plan->>'pending_input' IS NOT NULL
    THEN RAISE EXCEPTION 'paused timer caused full refresh or replay of approved proposal'; END IF;
 PERFORM set_config('test.manual_run',job.run_id::text,true);
END $$;
RESET SESSION AUTHORIZATION;
DO $$
BEGIN
 IF NOT EXISTS(SELECT 1 FROM ca_studio.forensic_window_run WHERE run_id=current_setting('test.manual_run')::uuid
   AND manual AND via_dataset AND total=1) THEN RAISE EXCEPTION 'incorrect manual refresh metadata'; END IF;
END $$;
ROLLBACK TO simulate_missing;
SET SESSION AUTHORIZATION coreanalytics_pipeline_worker;
DO $$
DECLARE d uuid:=current_setting('test.validation_dataset')::uuid; w uuid:=gen_random_uuid(); job jsonb; candidate uuid;
BEGIN
 candidate:=(ca_studio.forensic_window_step(current_setting('test.window_run')::uuid,current_setting('test.window_worker')::uuid,
     current_setting('test.window_lease')::bigint,'publish',1,1,current_setting('test.window_manifest')::jsonb)#>>'{}')::uuid;
 job:=ca_studio.historical_validation_claim(w,300);
 IF job#>>'{data,candidate,output_version_id}' IS DISTINCT FROM candidate::text
 OR NOT ca_studio.historical_validation_worker_complete(d,current_setting('test.newer_id')::uuid,candidate,(job#>>'{data,generation}')::bigint,w,
   '{"added":0,"removed":0,"changed":0}',gen_random_uuid(),repeat('a',64),100,gen_random_uuid(),gen_random_uuid(),0)
 THEN RAISE EXCEPTION 'combined snapshot did not pass through gate'; END IF;
 PERFORM set_config('test.window_candidate',candidate::text,true);
END $$;
RESET SESSION AUTHORIZATION;
DO $$
DECLARE d uuid:=current_setting('test.validation_dataset')::uuid;
BEGIN
 IF ca_studio.c1_native_stored_snapshot(d)->>'output_version_id' IS DISTINCT FROM current_setting('test.window_candidate') THEN
   RAISE EXCEPTION 'wrong active snapshot';
 END IF;
END $$;

-- Simulate the Sunday slot. A second tick must not dispatch a competing job,
-- and incomplete/out-of-order chunks must never reach the publication gate.
UPDATE ca_studio.forensic_window_schedule SET next_weekly=now()-interval '1 minute' WHERE dataset_id=current_setting('test.validation_dataset')::uuid;
SET SESSION AUTHORIZATION coreanalytics_pipeline_worker;
DO $$
DECLARE d uuid:=current_setting('test.validation_dataset')::uuid; w uuid:=gen_random_uuid();
        r uuid; job record; plan jsonb; g bigint; i int; rejected boolean:=false; source_pin jsonb;
BEGIN
 r:=ca_studio.forensic_tick();
 IF r IS NULL OR ca_studio.forensic_tick() IS NOT NULL THEN RAISE EXCEPTION 'weekly double dispatch'; END IF;
 SELECT * INTO job FROM ca_studio.c1_pipeline_claim(w,120,true);
 g:=job.lease_generation;
 source_pin:=ca_studio.c1_pipeline_direct_source(r,w,g,d);
 IF job.run_id IS DISTINCT FROM r OR source_pin->>'success' IS DISTINCT FROM 'true'
    THEN RAISE EXCEPTION 'weekly claim failed'; END IF;
 plan:=ca_studio.forensic_window_step(r,w,g,'plan');
 IF plan->>'kind' IS DISTINCT FROM 'weekly' OR (plan->>'total')::int IS DISTINCT FROM 13 OR
    plan#>>'{baseline,output_version_id}' IS DISTINCT FROM current_setting('test.window_candidate')
    THEN RAISE EXCEPTION 'weekly plan mismatch'; END IF;
 BEGIN
   PERFORM ca_studio.forensic_window_step(r,w,g,'chunk',2,5);
 EXCEPTION WHEN raise_exception THEN IF SQLERRM<>'WINDOW_STEP_INVALID' THEN RAISE; END IF; rejected:=true; END;
 IF NOT rejected THEN RAISE EXCEPTION 'skipped a period'; END IF;
 FOR i IN 1..13 LOOP
    IF ca_studio.c1_pipeline_execution_authorize(r,w,g) IS NOT TRUE
       OR ca_studio.c1_pipeline_direct_source(r,w,g,d) IS DISTINCT FROM source_pin
       THEN RAISE EXCEPTION 'weekly source pin not stable'; END IF;
    PERFORM ca_studio.forensic_window_step(r,w,g,'chunk',i,1);
 END LOOP;
 PERFORM set_config('test.weekly_run',r::text,true);
END $$;
RESET SESSION AUTHORIZATION;
DO $$
BEGIN
 IF NOT EXISTS(SELECT 1 FROM ca_studio.forensic_window_run WHERE run_id=current_setting('test.weekly_run')::uuid
    AND stage='merging' AND source_rows=13 AND completed=total AND NOT manual AND candidate IS NULL)
    OR ca_studio.c1_native_stored_snapshot(current_setting('test.validation_dataset')::uuid)->>'output_version_id'
    IS DISTINCT FROM current_setting('test.window_candidate') THEN RAISE EXCEPTION 'incorrect weekly progress'; END IF;
END $$;
