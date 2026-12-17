-- Called only from the disposable integration transaction. A second STORED
-- query is used only when it already has a baseline and no validation policy.
SAVEPOINT independent_refresh;
DO $$
DECLARE d uuid; actor uuid; existing uuid; base uuid:=gen_random_uuid(); s uuid:=gen_random_uuid();
BEGIN
 SELECT c.object_id,o.owner_user_id,(ca_studio.c1_native_stored_snapshot(c.object_id)->>'run_id')::uuid INTO d,actor,existing
 FROM ca_studio.object_catalog c JOIN ca_studio.object_owner o USING(object_type,object_id)
 WHERE c.object_status='NATIVE_STORED_DATASET' AND c.object_type='DATASET'
    AND NOT EXISTS(SELECT FROM ca_studio.historical_validation_policy p WHERE p.dataset_id=c.object_id)
    AND ca_studio.c1_pipeline_input_context(o.owner_user_id,c.object_id,true)->>'source_kind'='QUERY'
    AND ca_studio.c1_native_stored_snapshot(c.object_id)->>'run_id' IS NOT NULL
 ORDER BY c.object_id LIMIT 1;
 IF d IS NULL THEN RAISE EXCEPTION 'independent test needs a local unprotected SQL query dataset'; END IF;
 PERFORM set_config('test.d',d::text,true),set_config('test.u',actor::text,true);
 DELETE FROM ca_studio.dataset_refresh_config WHERE dataset_id=d;
 INSERT INTO ca_studio.job_run(run_id,object_type,object_id,requested_by,run_status,pipeline_version,lease_generation,finished_at)
 SELECT base,object_type,object_id,requested_by,'SUCCEEDED',pipeline_version,lease_generation,clock_timestamp()
 FROM ca_studio.job_run WHERE run_id=existing;
 INSERT INTO ca_studio.pipeline_source_snapshot(run_id,dataset_id,lease_generation,protected,authorization_token)
 SELECT base,dataset_id,lease_generation,protected,authorization_token FROM ca_studio.pipeline_source_snapshot WHERE run_id=existing;
 INSERT INTO ca_studio.pipeline_output(output_version_id,run_id,output_node_id,output_name,storage_path,row_count,schema_json)
 VALUES(gen_random_uuid(),base,'output','test',base::text||'/output-0',8,current_setting('test.schema')::jsonb);
 INSERT INTO ca_studio.object_catalog(object_type,object_id,object_name,object_status,created_by)
 VALUES('SCHEDULE',s,'Refresh fixture','NATIVE_SCHEDULE',actor);
 INSERT INTO ca_studio.object_owner(object_type,object_id,owner_user_id) VALUES('SCHEDULE',s,actor);
 INSERT INTO ca_studio.scheduler_state(schedule_id,target_type,target_id,schedule_definition,enabled,next_fire_at)
 VALUES(s,'DATASET',d,'{"frequency":"DAILY","time_of_day":"01:00"}',true,now()-interval '2 minutes');
END $$;
-- The application receives signed requests only. Never grant it access to the key.
DO $$
DECLARE epoch bigint:=extract(epoch from now()); n uuid; cmd text; k bytea; a text:=current_setting('test.u');
        d text:=current_setting('test.d'); i int:=0;
BEGIN
 SELECT secret INTO k FROM ca_studio_preview.signing_secret WHERE singleton=1;
 FOREACH cmd IN ARRAY ARRAY[
   '{"action":"save","mode":"INCREMENTAL","revision":0,"date_column":"amount","days":7,"keys":["id"]}',
   '{"action":"save","mode":"INCREMENTAL","revision":0,"date_column":"day","days":7,"keys":["id"]}',
   '{"action":"save","mode":"FULL","revision":0}',
   '{"action":"view"}',
   '{"action":"save","mode":"FULL","revision":1}'
 ] LOOP
   i:=i+1; n:=gen_random_uuid();
   PERFORM set_config('test.req'||i,jsonb_build_array(epoch,n,cmd,encode(public.hmac(convert_to(
     'dataset-refresh-v1|'||a||'|DATASET|'||d||'|'||epoch||'|'||n||'|'||cmd,'UTF8'),k,'sha256'),'hex'))::text,true);
 END LOOP;
END $$;
SET SESSION AUTHORIZATION coreanalytics_app;
DO $$
DECLARE r jsonb; result jsonb; i int;
BEGIN
 FOR i IN 1..4 LOOP
   r:=current_setting('test.req'||i)::jsonb;
   result:=ca_studio.dataset_refresh_control(current_setting('test.u')::uuid,current_setting('test.d')::uuid,
          (r->>0)::bigint,(r->>1)::uuid,r->>2,r->>3);
   IF (i=1 AND result->>'code' IS DISTINCT FROM 'REFRESH_INVALID')
   OR (i=3 AND result->>'code' IS DISTINCT FROM 'REFRESH_STALE')
   OR (i IN (2,4) AND (result#>>'{data,days}' IS DISTINCT FROM '7' OR result#>>'{data,protected}' IS DISTINCT FROM 'false'))
   THEN RAISE EXCEPTION 'setting % failed %',i,result->>'code'; END IF;
 END LOOP;
END $$;
RESET SESSION AUTHORIZATION;
SET SESSION AUTHORIZATION coreanalytics_pipeline_worker;
DO $$
DECLARE d uuid:=current_setting('test.d')::uuid; w uuid:=gen_random_uuid(); job record; plan jsonb;
   r uuid; g bigint; manifest jsonb; result jsonb;
BEGIN
 r:=(ca_studio.c1_native_schedule_tick()->>'run_id')::uuid;
 SELECT * INTO STRICT job FROM ca_studio.c1_pipeline_claim(w,180,true);
 g:=job.lease_generation;
 IF job.run_id IS DISTINCT FROM r OR job.object_id<>d OR ca_studio.c1_pipeline_direct_source(r,w,g,d)->>'success'
      IS DISTINCT FROM 'true' THEN RAISE EXCEPTION 'wrong scheduler job'; END IF;
 plan:=ca_studio.forensic_window_step(r,w,g,'plan');
 IF plan->>'days' IS DISTINCT FROM '7' OR plan->>'review_before' IS NOT NULL OR plan#>>'{baseline,row_count}' IS DISTINCT FROM '8'
   THEN RAISE EXCEPTION 'wrong non-forensic plan'; END IF;
 PERFORM ca_studio.forensic_window_step(r,w,g,'chunk',1,3);
 manifest:=jsonb_build_object('window','{"prior_rows":2,"missing":0,"window_rows":3}'::jsonb,
   'outputs',jsonb_build_array(jsonb_build_object('id','output','name','test','path',r::text||'/output-0','row_count',9,
   'schema',current_setting('test.schema')::jsonb)));
 BEGIN
   PERFORM ca_studio.forensic_window_step(r,w,g,'publish',1,3,jsonb_set(manifest,'{window,missing}','1'));
   RAISE EXCEPTION 'unreviewed deletion allowed';
 EXCEPTION WHEN raise_exception THEN IF SQLERRM<>'WINDOW_PUBLICATION_INVALID' THEN RAISE; END IF; END;
 result:=ca_studio.forensic_window_step(r,w,g,'publish',1,3,manifest);
 PERFORM set_config('test.unprotected_run',r::text,true);
END $$;
RESET SESSION AUTHORIZATION;
DO $$
DECLARE epoch bigint:=extract(epoch FROM now()); n uuid:=gen_random_uuid();
        a text:=current_setting('test.u'); d uuid:=current_setting('test.d')::uuid;
BEGIN
 IF ca_studio.c1_native_stored_snapshot(d)->>'row_count' IS DISTINCT FROM '9' OR
    EXISTS(SELECT 1 FROM ca_studio.historical_validation_policy WHERE dataset_id=d)
 THEN RAISE EXCEPTION 'merged snapshot not active'; END IF;
 PERFORM set_config('test.history',jsonb_build_array(epoch,n,encode(public.hmac(convert_to('studio-stored-jobs-v1|'||a||'|'||
    current_setting('test.unprotected_run')||'|'||epoch||'|'||n,'UTF8'),secret,'sha256'),'hex'))::text,true)
 FROM ca_studio_preview.signing_secret WHERE singleton=1;
END $$;
SET SESSION AUTHORIZATION coreanalytics_app;
DO $$
DECLARE r jsonb:=current_setting('test.req5')::jsonb; h jsonb:=current_setting('test.history')::jsonb; result jsonb;
BEGIN
 result:=ca_studio.dataset_refresh_control(current_setting('test.u')::uuid,current_setting('test.d')::uuid,
    (r->>0)::bigint,(r->>1)::uuid,r->>2,r->>3);
 IF result#>>'{data,mode}' IS DISTINCT FROM 'FULL' THEN RAISE EXCEPTION 'restore full failed'; END IF;
 result:=ca_studio.c1_native_stored_jobs(current_setting('test.u')::uuid,current_setting('test.unprotected_run')::uuid,
    (h->>0)::bigint,(h->>1)::uuid,h->>2)#>'{data,0,refresh}';
 IF result->>'mode' IS DISTINCT FROM 'INCREMENTAL' OR result->>'days' IS DISTINCT FROM '7'
    OR result->>'source_rows' IS DISTINCT FROM '3' OR result->>'parquet_rows' IS DISTINCT FROM '9'
    OR (result->>'end')::date-(result->>'start')::date IS DISTINCT FROM 6
    THEN RAISE EXCEPTION 'incorrect history'; END IF;
END $$;
RESET SESSION AUTHORIZATION;
ROLLBACK TO independent_refresh;
