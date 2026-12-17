-- Local Docker only. Install in a single transaction after the historical gate.
-- The regular queue owns leases, cancellation, input authorization and uniqueness.
CREATE TABLE IF NOT EXISTS ca_studio.forensic_window_schedule (
    dataset_id uuid PRIMARY KEY REFERENCES ca_studio.historical_validation_policy(dataset_id),
    owner_id uuid NOT NULL REFERENCES ca_identity.user_account(user_id),
    enabled boolean NOT NULL DEFAULT false,
    next_daily timestamptz, next_weekly timestamptz,
    CHECK (enabled = (next_daily IS NOT NULL AND next_weekly IS NOT NULL))
);
CREATE TABLE IF NOT EXISTS ca_studio.forensic_window_run (
    run_id uuid PRIMARY KEY REFERENCES ca_studio.job_run(run_id),
    dataset_id uuid NOT NULL REFERENCES ca_studio.historical_validation_policy(dataset_id),
    kind text NOT NULL CHECK (kind IN ('daily','weekly')),
    scheduled_for timestamptz NOT NULL,
    manual boolean NOT NULL,
    baseline uuid NOT NULL REFERENCES ca_studio.pipeline_output(output_version_id),
    policy_generation bigint NOT NULL,
    total integer NOT NULL CHECK (total IN (1,13)),
    completed integer NOT NULL DEFAULT 0 CHECK (completed BETWEEN 0 AND total),
    stage text NOT NULL DEFAULT 'queued' CHECK (stage IN ('queued','reading','merging','publishing','checking')),
    source_rows bigint NOT NULL DEFAULT 0 CHECK(source_rows>=0),
    candidate uuid REFERENCES ca_studio.pipeline_output(output_version_id),
    updated_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
ALTER TABLE ca_studio.forensic_window_run
    ADD COLUMN IF NOT EXISTS prior_rows bigint CHECK(prior_rows >= 0),
    ADD COLUMN IF NOT EXISTS missing bigint CHECK(missing >= 0 AND missing <= prior_rows),
    ADD COLUMN IF NOT EXISTS pending_input uuid REFERENCES ca_studio.pipeline_output(output_version_id),
    ADD COLUMN IF NOT EXISTS review_missing bigint CHECK(review_missing >= 0),
    ADD COLUMN IF NOT EXISTS via_dataset boolean NOT NULL DEFAULT false;
CREATE UNIQUE INDEX IF NOT EXISTS forensic_window_slot ON ca_studio.forensic_window_run(dataset_id,kind,scheduled_for) WHERE NOT manual;
CREATE INDEX IF NOT EXISTS forensic_window_recent ON ca_studio.forensic_window_run(dataset_id,kind,updated_at DESC);
CREATE UNIQUE INDEX IF NOT EXISTS forensic_window_candidate ON ca_studio.forensic_window_run(candidate) WHERE candidate IS NOT NULL;
REVOKE ALL ON ca_studio.forensic_window_schedule,ca_studio.forensic_window_run FROM PUBLIC,coreanalytics_app,coreanalytics_pipeline_worker;

-- The dataset policy exists independently of historical validation. Transfer
-- previously enrolled datasets once, preserving the scheduled WIB instant.
ALTER TABLE ca_studio.forensic_window_schedule DROP CONSTRAINT IF EXISTS forensic_window_schedule_check;
DO $upgrade$
DECLARE slot record; sid uuid; definition jsonb;
BEGIN
 IF to_regclass('ca_studio.dataset_refresh_config') IS NULL THEN
   CREATE TABLE ca_studio.dataset_refresh_config (
     dataset_id uuid PRIMARY KEY,
     mode text NOT NULL CHECK(mode IN ('FULL','INCREMENTAL')),
     days integer CHECK(days BETWEEN 1 AND 366),
     date_column text,
     key_columns text[],
     revision bigint NOT NULL DEFAULT 1,
     updated_by uuid NOT NULL REFERENCES ca_identity.user_account(user_id),
     updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
     CHECK ((mode='FULL' AND days IS NULL AND date_column IS NULL AND key_columns IS NULL) OR
            (mode='INCREMENTAL' AND days IS NOT NULL AND date_column IS NOT NULL AND key_columns IS NOT NULL
             AND cardinality(key_columns) BETWEEN 1 AND 8))
   );
   INSERT INTO ca_studio.dataset_refresh_config(dataset_id,mode,days,date_column,key_columns,updated_by)
     SELECT s.dataset_id,'INCREMENTAL',3,p.date_column,p.key_columns,s.owner_id
     FROM ca_studio.forensic_window_schedule s JOIN ca_studio.historical_validation_policy p USING(dataset_id);
   FOR slot IN SELECT s.*,c.object_name FROM ca_studio.forensic_window_schedule s
       JOIN ca_studio.object_catalog c ON c.object_type='DATASET' AND c.object_id=s.dataset_id
       WHERE s.enabled AND s.next_daily IS NOT NULL AND NOT EXISTS(
         SELECT 1 FROM ca_studio.scheduler_state n WHERE n.target_type='DATASET' AND n.target_id=s.dataset_id)
   LOOP
     sid:=gen_random_uuid();
     definition:=jsonb_build_object('schedule_name',left('Refresh '||slot.object_name,150),'target_type','STORED',
       'target_id',slot.dataset_id,'frequency','DAILY','time_of_day','01:00','enabled',false,'pipeline_version',NULL,
       'interval_minutes',NULL,'week_day',NULL,'month_day',NULL,'week_days_mask',NULL,'repeat_minutes',NULL);
     INSERT INTO ca_studio.object_catalog(object_type,object_id,object_name,object_status,created_by)
       VALUES('SCHEDULE',sid,definition->>'schedule_name','NATIVE_SCHEDULE',slot.owner_id);
     INSERT INTO ca_studio.object_owner(object_type,object_id,owner_user_id) VALUES('SCHEDULE',sid,slot.owner_id);
     INSERT INTO ca_studio.object_document(object_type,object_id,version,document,created_by)
       VALUES('SCHEDULE',sid,1,jsonb_build_object('source','POSTGRES_NATIVE','definition_state','NATIVE_SCHEDULE_DRAFT',
         'definition',definition),slot.owner_id);
     INSERT INTO ca_studio.scheduler_state(schedule_id,target_type,target_id,schedule_definition,enabled,next_fire_at)
       VALUES(sid,'DATASET',slot.dataset_id,definition,true,slot.next_daily);
   END LOOP;
   UPDATE ca_studio.forensic_window_schedule SET next_daily=NULL WHERE next_daily IS NOT NULL;
 END IF;
END $upgrade$;
ALTER TABLE ca_studio.forensic_window_schedule ADD CONSTRAINT forensic_window_schedule_check
    CHECK (next_daily IS NULL AND enabled = (next_weekly IS NOT NULL));
REVOKE ALL ON ca_studio.dataset_refresh_config FROM PUBLIC,coreanalytics_app,coreanalytics_pipeline_worker;

-- An unprotected dataset pins only its previous Parquet version. A protected
-- dataset additionally pins the policy generation and any outstanding proposal.
ALTER TABLE ca_studio.forensic_window_run
    DROP CONSTRAINT IF EXISTS forensic_window_run_dataset_id_fkey,
    DROP CONSTRAINT IF EXISTS forensic_window_run_stage_check,
    ADD CONSTRAINT forensic_window_run_stage_check CHECK(stage IN ('queued','reading','merging','publishing','checking','published')),
    ALTER COLUMN policy_generation DROP NOT NULL,
    ADD COLUMN IF NOT EXISTS window_days integer CHECK(window_days BETWEEN 1 AND 366),
    ADD COLUMN IF NOT EXISTS window_date_column text,
    ADD COLUMN IF NOT EXISTS window_keys text[],
    ADD COLUMN IF NOT EXISTS config_revision bigint;
UPDATE ca_studio.forensic_window_run w SET window_days=CASE WHEN w.kind='daily' THEN 3 END,
   window_date_column=p.date_column,window_keys=p.key_columns
FROM ca_studio.historical_validation_policy p WHERE w.dataset_id=p.dataset_id AND w.window_date_column IS NULL;

CREATE OR REPLACE FUNCTION ca_studio.forensic_next(p_kind text,p_after timestamptz)
RETURNS timestamptz LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 WITH local_time AS (SELECT p_after AT TIME ZONE 'Asia/Jakarta' AS t),
 slots AS (SELECT t,CASE WHEN p_kind='weekly' THEN date_trunc('week',t)+interval '6 days 2 hours'
                         ELSE date_trunc('day',t)+interval '1 hour' END AS slot FROM local_time)
 SELECT (CASE WHEN slot>t THEN slot WHEN p_kind='weekly' THEN slot+interval '7 days'
              ELSE slot+interval '1 day' END) AT TIME ZONE 'Asia/Jakarta' FROM slots
$$;
REVOKE ALL ON FUNCTION ca_studio.forensic_next(text,timestamptz) FROM PUBLIC;

CREATE OR REPLACE FUNCTION ca_studio.forensic_enqueue(d uuid,actor uuid,k text,scheduled timestamptz,manual_run boolean)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE pol ca_studio.historical_validation_policy%ROWTYPE; src jsonb; id uuid;
BEGIN
 IF k IS NULL OR k<>'weekly' OR scheduled IS NULL THEN RETURN NULL; END IF;
 PERFORM 1 FROM ca_studio.object_owner WHERE object_type='DATASET' AND object_id=d AND owner_user_id=actor FOR UPDATE SKIP LOCKED;
 IF NOT FOUND THEN RETURN NULL; END IF;
 SELECT * INTO pol FROM ca_studio.historical_validation_policy WHERE dataset_id=d AND state IN ('ready','pending') FOR UPDATE SKIP LOCKED;
 IF NOT FOUND OR pol.active_output_id::text IS DISTINCT FROM (ca_studio.c1_native_stored_snapshot(d)->>'output_version_id') THEN RETURN NULL; END IF;
 src:=ca_studio.c1_pipeline_input_context(actor,d,true);
 IF src->>'source_kind' IS DISTINCT FROM 'QUERY' OR src->>'connector_type' IS DISTINCT FROM 'sqlserver'
    OR src->>'row_policy_enabled' IS DISTINCT FROM 'false' OR src->>'query_text' IS NULL THEN RETURN NULL; END IF;
 INSERT INTO ca_studio.job_run(run_id,object_type,object_id,requested_by,run_status,request_id,pipeline_version)
 VALUES(gen_random_uuid(),'DATASET',d,actor,'QUEUED',gen_random_uuid(),(src->>'dataset_version')::integer)
 ON CONFLICT (object_id) WHERE object_type='DATASET' AND pipeline_version IS NOT NULL
    AND run_status IN ('QUEUED','RUNNING') DO NOTHING RETURNING run_id INTO id;
 IF id IS NULL THEN RETURN NULL; END IF;
 INSERT INTO ca_studio.forensic_window_run(run_id,dataset_id,kind,scheduled_for,manual,baseline,policy_generation,total,pending_input,window_date_column,window_keys)
 VALUES(id,d,k,scheduled,manual_run,pol.active_output_id,pol.generation,13,pol.candidate_output_id,pol.date_column,pol.key_columns);
 RETURN id;
END $$;
REVOKE ALL ON FUNCTION ca_studio.forensic_enqueue(uuid,uuid,text,timestamptz,boolean) FROM PUBLIC;

CREATE OR REPLACE FUNCTION ca_studio.forensic_tick()
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE slot record; id uuid; t timestamptz:=clock_timestamp();
BEGIN
 IF session_user<>'coreanalytics_pipeline_worker' OR current_database()<>'coreanalytics' THEN RETURN NULL; END IF;
 FOR slot IN SELECT dataset_id,owner_id,next_weekly AS due
             FROM ca_studio.forensic_window_schedule WHERE enabled AND next_weekly<=t
             ORDER BY due FOR UPDATE SKIP LOCKED LOOP
    -- Only an in-flight ingest or comparison needs to finish first.
    id:=ca_studio.forensic_enqueue(slot.dataset_id,slot.owner_id,'weekly',slot.due,false);
    IF id IS NOT NULL THEN
       UPDATE ca_studio.forensic_window_schedule SET
         next_weekly=ca_studio.forensic_next('weekly',slot.due)
       WHERE dataset_id=slot.dataset_id;
       RETURN id;
    END IF;
 END LOOP;
 RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION ca_studio.forensic_tick() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION ca_studio.forensic_tick() TO coreanalytics_pipeline_worker;


-- Only the final, verified manifest is admitted. Raw chunks live under a
-- private staging root, never under job_run.run_id, including during recovery.
CREATE OR REPLACE FUNCTION ca_studio.forensic_output_guard()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE r ca_studio.forensic_window_run%ROWTYPE; d uuid;
BEGIN
 SELECT * INTO r FROM ca_studio.forensic_window_run WHERE run_id=NEW.run_id;
 IF FOUND THEN
   IF r.stage<>'publishing' OR r.completed<>r.total OR r.candidate IS NOT NULL
      OR NEW.output_node_id<>'output' OR NEW.storage_path<>NEW.run_id::text||'/output-0'
      OR NOT EXISTS(SELECT 1 FROM ca_studio.pipeline_output o
          LEFT JOIN ca_studio.historical_validation_policy p ON p.dataset_id=r.dataset_id
          WHERE o.output_version_id=coalesce(r.pending_input,r.baseline)
          AND p.generation IS NOT DISTINCT FROM r.policy_generation
          AND (p.dataset_id IS NOT NULL AND p.state IN ('ready','pending') AND p.active_output_id=r.baseline
               OR p.dataset_id IS NULL AND r.via_dataset AND r.missing=0 AND r.pending_input IS NULL)
          AND p.candidate_output_id IS NOT DISTINCT FROM r.pending_input
          AND (r.pending_input IS NULL OR r.review_missing IS NOT NULL)
          AND o.schema_json=NEW.schema_json
          AND r.prior_rows<=o.row_count AND r.prior_rows-r.missing<=r.source_rows
          AND NEW.row_count=o.row_count-r.prior_rows+r.source_rows) THEN
      RAISE EXCEPTION 'WINDOW_PUBLICATION_INVALID';
   END IF;
 ELSIF EXISTS(SELECT 1 FROM ca_studio.historical_validation_materialization WHERE run_id=NEW.run_id) THEN
   -- The review copy reverses only historical additions and removals.
   -- A truncated copy must roll back the whole decision including the audit.
   IF EXISTS (
       SELECT 1 FROM ca_studio.historical_validation_materialization m
       JOIN ca_studio.forensic_window_run w ON w.candidate=m.candidate_output_id
       JOIN ca_studio.historical_validation_policy p ON p.dataset_id=m.dataset_id AND p.candidate_output_id=w.candidate
       JOIN ca_studio.pipeline_output o ON o.output_version_id=w.candidate
       LEFT JOIN ca_studio.historical_validation_event e ON e.dataset_id=m.dataset_id
          AND e.candidate_output_id=w.candidate AND e.action='PENDING' AND e.generation=w.policy_generation+2
       WHERE m.run_id=NEW.run_id AND (e.event_id IS NULL OR NEW.schema_json IS DISTINCT FROM o.schema_json
          OR NEW.row_count IS DISTINCT FROM o.row_count+coalesce(w.review_missing,w.missing)-(e.counts->>'added')::bigint)
   ) THEN RAISE EXCEPTION 'WINDOW_REVIEW_INVALID'; END IF;
 ELSIF NEW.output_node_id='output' THEN
   SELECT object_id INTO d FROM ca_studio.job_run WHERE run_id=NEW.run_id AND object_type='DATASET';
   IF d IS NOT NULL AND EXISTS(SELECT 1 FROM ca_studio.dataset_refresh_config WHERE dataset_id=d AND mode='INCREMENTAL') THEN
      RAISE EXCEPTION 'WINDOW_PUBLICATION_INVALID';
   END IF;
   IF d IS NOT NULL AND EXISTS(SELECT 1 FROM ca_studio.historical_validation_policy p
       JOIN ca_studio.forensic_window_run w ON w.candidate=p.candidate_output_id
       WHERE p.dataset_id=d AND p.state IN ('pending','checking')) THEN
      RAISE EXCEPTION 'WINDOW_REVIEW_IN_PROGRESS';
   END IF;
 END IF;
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION ca_studio.forensic_output_guard() FROM PUBLIC;
CREATE OR REPLACE TRIGGER forensic_output_guard BEFORE INSERT ON ca_studio.pipeline_output
 FOR EACH ROW EXECUTE FUNCTION ca_studio.forensic_output_guard();

-- The gate inserts this event in the very same transaction as the active
-- pointer update. A missing audit delta therefore rolls back the promotion.
CREATE OR REPLACE FUNCTION ca_studio.forensic_check_removals()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE expected bigint;
BEGIN
 SELECT coalesce(review_missing,missing) INTO expected FROM ca_studio.forensic_window_run
 WHERE dataset_id=NEW.dataset_id AND candidate=NEW.candidate_output_id;
 IF FOUND AND (expected IS NULL OR (NEW.counts->>'removed')::bigint IS DISTINCT FROM expected
     OR (expected>0 AND NEW.action<>'PENDING')) THEN
    RAISE EXCEPTION 'WINDOW_REVIEW_REQUIRED';
 END IF;
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION ca_studio.forensic_check_removals() FROM PUBLIC;
CREATE OR REPLACE TRIGGER forensic_check_removals BEFORE INSERT ON ca_studio.historical_validation_event
 FOR EACH ROW WHEN (NEW.action IN ('AUTO_APPROVED','PENDING')) EXECUTE FUNCTION ca_studio.forensic_check_removals();

CREATE OR REPLACE FUNCTION ca_studio.forensic_window_step(
    id uuid,worker uuid,lease bigint,operation text,idx integer DEFAULT 0,n bigint DEFAULT 0,manifest jsonb DEFAULT NULL
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE r ca_studio.forensic_window_run%ROWTYPE; pol ca_studio.historical_validation_policy%ROWTYPE;
        cfg ca_studio.dataset_refresh_config%ROWTYPE; anchor timestamptz;
        j ca_studio.job_run%ROWTYPE; snap jsonb; carry jsonb; outcome text; output_id uuid;
BEGIN
 IF session_user<>'coreanalytics_pipeline_worker' OR current_database()<>'coreanalytics' THEN RAISE EXCEPTION 'PIPELINE_LEASE_LOST'; END IF;
 SELECT * INTO j FROM ca_studio.job_run WHERE run_id=id AND worker_id=worker AND lease_generation=lease
     AND lease_expires_at>clock_timestamp() AND run_status='RUNNING' AND NOT cancel_requested FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'PIPELINE_LEASE_LOST'; END IF;
 SELECT * INTO r FROM ca_studio.forensic_window_run WHERE run_id=id FOR UPDATE;
 IF NOT FOUND AND operation='plan' THEN
    IF j.object_type<>'DATASET' THEN RETURN NULL; END IF;
    SELECT * INTO cfg FROM ca_studio.dataset_refresh_config WHERE dataset_id=j.object_id FOR SHARE;
    SELECT * INTO pol FROM ca_studio.historical_validation_policy WHERE dataset_id=j.object_id FOR UPDATE;
    IF pol.dataset_id IS NOT NULL AND pol.state NOT IN ('ready','pending') THEN RAISE EXCEPTION 'WINDOW_BUSY'; END IF;
    IF cfg.mode IS DISTINCT FROM 'INCREMENTAL' THEN
       IF pol.state='pending' THEN RAISE EXCEPTION 'WINDOW_REVIEW_IN_PROGRESS'; END IF;
       RETURN NULL;
    END IF;
    snap:=ca_studio.c1_native_stored_snapshot(j.object_id);
    IF snap->>'output_version_id' IS NULL OR (pol.dataset_id IS NOT NULL AND
       (pol.active_output_id::text IS DISTINCT FROM snap->>'output_version_id' OR pol.date_column<>cfg.date_column
         OR pol.key_columns<>cfg.key_columns)) THEN RAISE EXCEPTION 'WINDOW_BASELINE_CHANGED'; END IF;
    SELECT sd.scheduled_for INTO anchor FROM ca_studio.schedule_dispatch sd WHERE sd.run_id=id;
    INSERT INTO ca_studio.forensic_window_run(run_id,dataset_id,kind,scheduled_for,manual,baseline,
        policy_generation,total,pending_input,via_dataset,window_days,window_date_column,window_keys,config_revision)
    VALUES(id,j.object_id,'daily',coalesce(anchor,j.submitted_at),anchor IS NULL,(snap->>'output_version_id')::uuid,
        pol.generation,1,pol.candidate_output_id,true,cfg.days,cfg.date_column,cfg.key_columns,cfg.revision) RETURNING * INTO r;
 END IF;
 IF r.run_id IS NULL OR j.object_id<>r.dataset_id OR j.object_type<>'DATASET'
    OR lease<>1 OR idx IS NULL OR n IS NULL OR n<0 THEN RAISE EXCEPTION 'WINDOW_RUN_INVALID'; END IF;
 SELECT * INTO pol FROM ca_studio.historical_validation_policy WHERE dataset_id=r.dataset_id FOR UPDATE;
 IF pol.generation IS DISTINCT FROM r.policy_generation OR (pol.dataset_id IS NOT NULL AND
      (pol.state NOT IN ('ready','pending') OR pol.active_output_id<>r.baseline
       OR pol.candidate_output_id IS DISTINCT FROM r.pending_input))
    OR (r.via_dataset AND NOT EXISTS (SELECT 1 FROM ca_studio.dataset_refresh_config
       WHERE dataset_id=r.dataset_id AND revision=r.config_revision AND mode='INCREMENTAL')) THEN
    RAISE EXCEPTION 'WINDOW_BASELINE_CHANGED';
 END IF;
 IF j.lease_expires_at<=clock_timestamp() THEN RAISE EXCEPTION 'PIPELINE_LEASE_LOST'; END IF;
 IF operation='plan' AND r.stage='queued' THEN
    snap:=ca_studio.c1_native_stored_snapshot(r.dataset_id);
    IF snap->>'output_version_id' IS DISTINCT FROM r.baseline::text THEN RAISE EXCEPTION 'WINDOW_BASELINE_CHANGED'; END IF;
    IF r.pending_input IS NOT NULL THEN
       -- Carry proposals outside the next source window, but continue to
       -- compare against the separately pinned, safe dashboard snapshot.
       SELECT jsonb_build_object('output_version_id',o.output_version_id,'run_id',o.run_id,
                'output_node_id',o.output_node_id,'row_count',o.row_count,'schema_json',o.schema_json::text)
       INTO carry FROM ca_studio.pipeline_output o JOIN ca_studio.job_run src USING(run_id)
       WHERE o.output_version_id=r.pending_input AND NOT o.historical_retired AND o.output_node_id='output'
         AND src.object_type='DATASET' AND src.object_id=r.dataset_id AND src.run_status='SUCCEEDED'
         AND ca_studio.c1_pipeline_bound_inputs_current(src.run_id,src.lease_generation);
       IF NOT FOUND THEN RAISE EXCEPTION 'WINDOW_BASELINE_CHANGED'; END IF;
    END IF;
    UPDATE ca_studio.forensic_window_run SET stage='reading',updated_at=clock_timestamp() WHERE run_id=id;
    RETURN jsonb_build_object('baseline',snap,'pending_input',carry,'keys',r.window_keys,'date_column',r.window_date_column,'days',r.window_days,
          'kind',r.kind,'scheduled_for',r.scheduled_for,'total',r.total,
          'review_before',(r.scheduled_for AT TIME ZONE 'Asia/Jakarta')::date-pol.grace_days);
 ELSIF operation='chunk' AND r.stage='reading' AND idx=r.completed+1 AND idx<=r.total THEN
    UPDATE ca_studio.forensic_window_run SET completed=idx,source_rows=source_rows+n,
        stage=CASE WHEN idx=total THEN 'merging' ELSE 'reading' END,updated_at=clock_timestamp() WHERE run_id=id;
    RETURN 'true'::jsonb;
 ELSIF operation='publish' AND r.stage='merging' AND r.completed=r.total AND idx=r.total
       AND n=r.source_rows AND n>0 AND manifest IS NOT NULL AND (manifest#>>'{window,window_rows}')::bigint=n THEN
    IF (ca_studio.c1_native_stored_snapshot(r.dataset_id)->>'output_version_id') IS DISTINCT FROM r.baseline::text
       OR NOT EXISTS(SELECT 1 FROM ca_studio.object_owner WHERE object_type='DATASET' AND object_id=r.dataset_id AND owner_user_id=j.requested_by)
       THEN RAISE EXCEPTION 'WINDOW_BASELINE_CHANGED'; END IF;
    -- No other session can see 'publishing'. Complete rechecks the lease,
    -- authorization and input versions and invokes the historical gate.
    UPDATE ca_studio.forensic_window_run SET stage='publishing',prior_rows=(manifest#>>'{window,prior_rows}')::bigint,
        missing=(manifest#>>'{window,missing}')::bigint,
        review_missing=CASE WHEN r.pending_input IS NOT NULL THEN (manifest#>>'{window,review_missing}')::bigint END
        WHERE run_id=id;
    outcome:=ca_studio.c1_pipeline_complete(id,worker,lease,'SUCCEEDED',manifest-'window',NULL);
    IF outcome IS DISTINCT FROM 'SUCCEEDED' THEN RAISE EXCEPTION 'WINDOW_PUBLICATION_INVALID'; END IF;
    IF r.policy_generation IS NULL THEN
       SELECT o.output_version_id INTO output_id FROM ca_studio.pipeline_output o
       WHERE o.run_id=id AND o.output_node_id='output'
         AND o.output_version_id::text=ca_studio.c1_native_stored_snapshot(r.dataset_id)->>'output_version_id'
         AND NOT EXISTS(SELECT 1 FROM ca_studio.historical_validation_policy WHERE dataset_id=r.dataset_id);
       IF NOT FOUND THEN RAISE EXCEPTION 'WINDOW_PUBLICATION_INVALID'; END IF;
       UPDATE ca_studio.forensic_window_run SET stage='published',candidate=output_id,updated_at=clock_timestamp() WHERE run_id=id;
       RETURN to_jsonb(output_id);
    END IF;
    SELECT p.candidate_output_id INTO output_id FROM ca_studio.historical_validation_policy p
        JOIN ca_studio.pipeline_output o ON o.output_version_id=p.candidate_output_id
        WHERE p.dataset_id=r.dataset_id AND p.state='checking' AND p.active_output_id=r.baseline
          AND p.generation=r.policy_generation+1 AND o.run_id=id;
    IF NOT FOUND THEN RAISE EXCEPTION 'WINDOW_GATE_MISSING'; END IF;
    UPDATE ca_studio.forensic_window_run SET stage='checking',candidate=output_id,updated_at=clock_timestamp() WHERE run_id=id;
    RETURN to_jsonb(output_id);
 END IF;
 RAISE EXCEPTION 'WINDOW_STEP_INVALID';
END $$;
REVOKE ALL ON FUNCTION ca_studio.forensic_window_step(uuid,uuid,bigint,text,integer,bigint,jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION ca_studio.forensic_window_step(uuid,uuid,bigint,text,integer,bigint,jsonb) TO coreanalytics_pipeline_worker;


CREATE OR REPLACE FUNCTION ca_studio.forensic_window_control(
    actor uuid,d uuid,epoch_s bigint,nonce uuid,op text,signature text
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE key_bytes bytea; ctx text; rights jsonb; policy jsonb; owner_id_v uuid; src jsonb;
        s ca_studio.forensic_window_schedule%ROWTYPE; latest jsonb;
        t timestamptz:=clock_timestamp(); supported boolean; busy boolean;
        denied CONSTANT jsonb:='{"success":false,"code":"VALIDATION_ACCESS_DENIED"}';
BEGIN
 IF session_user<>'coreanalytics_app' OR current_database()<>'coreanalytics' OR actor IS NULL OR d IS NULL
    OR epoch_s IS NULL OR nonce IS NULL OR abs(extract(epoch FROM t)-epoch_s)>30 OR op IS NULL
    OR op NOT IN ('view','enable','pause','weekly') THEN RETURN denied; END IF;
 SELECT secret INTO key_bytes FROM ca_studio_preview.signing_secret WHERE singleton=1;
 ctx:=actor||'|DATASET|'||d||'|'||epoch_s||'|'||nonce;
 IF key_bytes IS NULL OR signature IS DISTINCT FROM encode(public.hmac(convert_to(
    'forensic-window-v1|'||ctx||'|'||op,'UTF8'),key_bytes,'sha256'),'hex') THEN RETURN denied; END IF;
 rights:=ca_studio.historical_validation_control(actor,d,epoch_s,nonce,'{"action":"VIEW"}',
    encode(public.hmac(convert_to('historical-validation-v1|'||ctx||'|{"action":"VIEW"}','UTF8'),key_bytes,'sha256'),'hex'));
 policy:=rights->'data';
 IF rights->>'success' IS DISTINCT FROM 'true' OR policy->>'active_output_id' IS NULL THEN RETURN denied; END IF;
 SELECT owner_user_id INTO owner_id_v FROM ca_studio.object_owner WHERE object_type='DATASET' AND object_id=d;
 src:=ca_studio.c1_pipeline_input_context(owner_id_v,d,true);
 supported:=coalesce(src->>'source_kind'='QUERY' AND src->>'connector_type'='sqlserver' AND
        src->>'row_policy_enabled'='false' AND src->>'query_text' IS NOT NULL,false);
 IF op<>'view' THEN
   IF owner_id_v IS DISTINCT FROM actor THEN RETURN denied; END IF;
   INSERT INTO ca_studio.access_request_nonce VALUES(nonce,to_timestamp(epoch_s+31)) ON CONFLICT DO NOTHING;
   IF NOT FOUND THEN RETURN denied; END IF;
   IF NOT supported AND op<>'pause' THEN RETURN '{"success":false,"code":"WINDOW_UNSUPPORTED"}'; END IF;
   IF op='enable' THEN
     INSERT INTO ca_studio.forensic_window_schedule(dataset_id,owner_id,enabled,next_daily,next_weekly)
     VALUES(d,actor,true,NULL,ca_studio.forensic_next('weekly',t))
     ON CONFLICT(dataset_id) DO UPDATE SET enabled=true,owner_id=actor,next_daily=excluded.next_daily,next_weekly=excluded.next_weekly
     WHERE NOT ca_studio.forensic_window_schedule.enabled OR ca_studio.forensic_window_schedule.owner_id<>actor;
   ELSIF op='pause' THEN
     UPDATE ca_studio.forensic_window_schedule SET enabled=false,next_daily=NULL,next_weekly=NULL WHERE dataset_id=d;
   ELSIF ca_studio.forensic_enqueue(d,actor,op,t,true) IS NULL THEN
     RETURN '{"success":false,"code":"WINDOW_BUSY"}';
   END IF;
 END IF;
 SELECT * INTO s FROM ca_studio.forensic_window_schedule WHERE dataset_id=d;
 SELECT EXISTS(SELECT 1 FROM ca_studio.job_run WHERE object_type='DATASET' AND object_id=d AND run_status IN ('QUEUED','RUNNING')) INTO busy;
 SELECT jsonb_object_agg(x.kind,to_jsonb(x)) INTO latest FROM (
   SELECT DISTINCT ON(w.kind) w.kind,w.scheduled_for,w.total,w.completed,w.source_rows,w.manual,w.via_dataset,
       j.submitted_at,j.error_code,coalesce(e.created_at,j.finished_at,w.updated_at) AS updated_at,
       CASE WHEN j.run_status IN ('FAILED','CANCELLED') THEN lower(j.run_status)
            WHEN e.action='PENDING' AND w.candidate::text IS DISTINCT FROM policy->>'candidate_output_id'
               THEN 'superseded'
            WHEN j.run_status='SUCCEEDED' THEN lower(coalesce(e.action,'checking'))
            ELSE w.stage END AS stage
   FROM ca_studio.forensic_window_run w JOIN ca_studio.job_run j ON j.run_id=w.run_id
   LEFT JOIN LATERAL (SELECT action,created_at FROM ca_studio.historical_validation_event
        WHERE dataset_id=d AND candidate_output_id=w.candidate ORDER BY event_id DESC LIMIT 1) e ON true
   WHERE w.dataset_id=d AND w.kind='weekly' ORDER BY w.kind,j.submitted_at DESC
 ) x;
 RETURN jsonb_build_object('success',true,'data',jsonb_build_object(
   'can_manage',actor=owner_id_v,'supported',supported,'enabled',coalesce(s.enabled,false),
   'next_weekly',s.next_weekly,'busy',busy,'state',policy->>'state',
   'generation',policy->'generation','grace_days',policy->'grace_days','latest',coalesce(latest,'{}'::jsonb)));
END $$;
REVOKE ALL ON FUNCTION ca_studio.forensic_window_control(uuid,uuid,bigint,uuid,text,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION ca_studio.forensic_window_control(uuid,uuid,bigint,uuid,text,text) TO coreanalytics_app;
