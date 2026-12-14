-- Opt-in historical validation gate. A dataset without a policy keeps its
-- existing snapshot selection. Application APIs must create a policy only
-- after validating ownership, keys, date column, and reviewer permissions.
CREATE TABLE ca_studio.historical_validation_policy (
    dataset_id uuid PRIMARY KEY,
    key_columns text[] NOT NULL CHECK (cardinality(key_columns) BETWEEN 1 AND 8),
    date_column text NOT NULL CHECK (length(date_column) BETWEEN 1 AND 128),
    grace_days integer NOT NULL DEFAULT 0 CHECK (grace_days BETWEEN 0 AND 3650),
    reviewer_user_id uuid NOT NULL REFERENCES ca_identity.user_account(user_id),
    active_output_id uuid NOT NULL REFERENCES ca_studio.pipeline_output(output_version_id),
    candidate_output_id uuid REFERENCES ca_studio.pipeline_output(output_version_id),
    state text NOT NULL DEFAULT 'ready' CHECK (state IN ('ready','checking','pending','error')),
    generation bigint NOT NULL DEFAULT 0 CHECK (generation >= 0),
    lease_worker uuid,
    lease_expires_at timestamptz,
    created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    CHECK ((state = 'ready' AND candidate_output_id IS NULL) OR
           (state <> 'ready' AND candidate_output_id IS NOT NULL)),
    CHECK (active_output_id IS DISTINCT FROM candidate_output_id),
    CHECK ((lease_worker IS NULL) = (lease_expires_at IS NULL))
);
REVOKE ALL ON ca_studio.historical_validation_policy FROM PUBLIC, coreanalytics_app, coreanalytics_pipeline_worker;

-- Identifies worker-created review-safe runs so the ingest trigger does not
-- mistake them for a new upstream candidate.
CREATE TABLE ca_studio.historical_validation_materialization (
    run_id uuid PRIMARY KEY,
    dataset_id uuid NOT NULL REFERENCES ca_studio.historical_validation_policy(dataset_id),
    candidate_output_id uuid NOT NULL REFERENCES ca_studio.pipeline_output(output_version_id),
    created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
REVOKE ALL ON ca_studio.historical_validation_materialization FROM PUBLIC,coreanalytics_app,coreanalytics_pipeline_worker;

CREATE TABLE ca_studio.historical_validation_worker_health (
    worker_id uuid PRIMARY KEY,
    last_seen timestamptz NOT NULL
);
REVOKE ALL ON ca_studio.historical_validation_worker_health FROM PUBLIC,coreanalytics_app,coreanalytics_pipeline_worker;

-- Setup is staged independently of policy activation. A failed key scan must
-- not silently activate protection on an unsuitable baseline.
CREATE TABLE ca_studio.historical_validation_setup (
    dataset_id uuid PRIMARY KEY,
    requested_by uuid NOT NULL REFERENCES ca_identity.user_account(user_id),
    reviewer_user_id uuid NOT NULL REFERENCES ca_identity.user_account(user_id),
    key_columns text[] NOT NULL CHECK(cardinality(key_columns) BETWEEN 1 AND 8),
    date_column text NOT NULL,
    grace_days integer NOT NULL CHECK(grace_days BETWEEN 0 AND 3650),
    baseline_output_id uuid NOT NULL REFERENCES ca_studio.pipeline_output(output_version_id),
    status text NOT NULL CHECK(status IN ('queued','checking','error')),
    generation bigint NOT NULL DEFAULT 0,
    lease_worker uuid,
    lease_expires_at timestamptz,
    updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    CHECK ((lease_worker IS NULL)=(lease_expires_at IS NULL))
);
REVOKE ALL ON ca_studio.historical_validation_setup FROM PUBLIC,coreanalytics_app,coreanalytics_pipeline_worker;

-- Only candidates superseded before approval enter this queue. Keep immutable
-- audit deltas and metadata; the queue concerns candidate Parquet bytes only.
ALTER TABLE ca_studio.pipeline_output ADD COLUMN historical_retired boolean NOT NULL DEFAULT false;
CREATE TABLE ca_studio.historical_validation_retired_candidate (
    output_version_id uuid PRIMARY KEY REFERENCES ca_studio.pipeline_output(output_version_id),
    dataset_id uuid NOT NULL REFERENCES ca_studio.historical_validation_policy(dataset_id),
    not_before timestamptz NOT NULL DEFAULT (clock_timestamp()+interval '1 hour'),
    lease_worker uuid,
    lease_expires_at timestamptz,
    state text NOT NULL DEFAULT 'queued' CHECK(state IN ('queued','removed')),
    CHECK ((lease_worker IS NULL)=(lease_expires_at IS NULL))
);
REVOKE ALL ON ca_studio.historical_validation_retired_candidate FROM PUBLIC,coreanalytics_app,coreanalytics_pipeline_worker;

-- Serialize direct pipeline pins with candidate retirement. Once retired, a
-- candidate cannot acquire a new direct pin; existing pins prevent collection.
CREATE FUNCTION ca_studio.historical_validation_block_retired_pin()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $pin$
DECLARE retired boolean;
BEGIN
    SELECT historical_retired INTO retired FROM ca_studio.pipeline_output WHERE output_version_id=NEW.output_version_id FOR SHARE;
    IF retired AND NOT EXISTS(SELECT 1 FROM ca_studio.pipeline_output_source_snapshot WHERE run_id=NEW.run_id AND output_version_id=NEW.output_version_id) THEN
        RAISE EXCEPTION 'VALIDATION_CANDIDATE_RETIRED';
    END IF;
    RETURN NEW;
END
$pin$;
REVOKE ALL ON FUNCTION ca_studio.historical_validation_block_retired_pin() FROM PUBLIC,coreanalytics_app,coreanalytics_pipeline_worker;
CREATE TRIGGER historical_validation_block_retired_pin BEFORE INSERT ON ca_studio.pipeline_output_source_snapshot
FOR EACH ROW EXECUTE FUNCTION ca_studio.historical_validation_block_retired_pin();

CREATE FUNCTION ca_studio.historical_validation_worker_ping(p_worker uuid)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $ping$
BEGIN
    IF current_database()<>'coreanalytics' OR session_user<>'coreanalytics_pipeline_worker' OR p_worker IS NULL THEN RETURN false; END IF;
    INSERT INTO ca_studio.historical_validation_worker_health(worker_id,last_seen) VALUES(p_worker,clock_timestamp())
    ON CONFLICT(worker_id) DO UPDATE SET last_seen=EXCLUDED.last_seen;
    DELETE FROM ca_studio.historical_validation_worker_health WHERE last_seen < clock_timestamp()-interval '1 day';
    RETURN true;
END
$ping$;
REVOKE ALL ON FUNCTION ca_studio.historical_validation_worker_ping(uuid) FROM PUBLIC,coreanalytics_app,coreanalytics_pipeline_worker;

CREATE FUNCTION ca_studio.historical_validation_retire_claim(p_worker uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $retire$
DECLARE item record;
BEGIN
    IF current_database()<>'coreanalytics' OR session_user<>'coreanalytics_pipeline_worker' OR p_worker IS NULL THEN
      RETURN '{"success":false,"code":"VALIDATION_ACCESS_DENIED"}'; END IF;
    SELECT q.output_version_id,q.dataset_id,o.run_id INTO item
    FROM ca_studio.historical_validation_retired_candidate q
    JOIN ca_studio.pipeline_output o ON o.output_version_id=q.output_version_id
    JOIN ca_studio.job_run j ON j.run_id=o.run_id AND j.object_type='DATASET' AND j.object_id=q.dataset_id AND j.run_status='SUCCEEDED'
    WHERE q.state='queued' AND q.not_before<clock_timestamp() AND (q.lease_expires_at IS NULL OR q.lease_expires_at<clock_timestamp())
      AND o.output_node_id='output' AND o.storage_path=o.run_id::text||'/output-0'
      AND o.historical_retired
      AND NOT EXISTS(SELECT 1 FROM ca_studio.historical_validation_policy p WHERE p.dataset_id=q.dataset_id AND q.output_version_id IN (p.active_output_id,p.candidate_output_id))
      AND NOT EXISTS(SELECT 1 FROM ca_studio.pipeline_output_source_snapshot s WHERE s.output_version_id=q.output_version_id)
      AND NOT EXISTS(SELECT 1 FROM ca_studio.historical_validation_setup s WHERE s.baseline_output_id=q.output_version_id)
      AND NOT EXISTS(SELECT 1 FROM ca_studio.historical_validation_materialization m WHERE m.run_id=o.run_id)
    ORDER BY q.not_before,q.output_version_id FOR UPDATE OF q SKIP LOCKED LIMIT 1;
    IF NOT FOUND THEN RETURN '{"success":true,"data":null}'; END IF;
    UPDATE ca_studio.historical_validation_retired_candidate SET lease_worker=p_worker,lease_expires_at=clock_timestamp()+interval '10 minutes'
      WHERE output_version_id=item.output_version_id;
    RETURN jsonb_build_object('success',true,'data',jsonb_build_object('output_version_id',item.output_version_id,'run_id',item.run_id));
END
$retire$;
REVOKE ALL ON FUNCTION ca_studio.historical_validation_retire_claim(uuid) FROM PUBLIC,coreanalytics_app,coreanalytics_pipeline_worker;

CREATE FUNCTION ca_studio.historical_validation_retire_finish(p_worker uuid,p_output uuid)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $retire$
BEGIN
    IF session_user<>'coreanalytics_pipeline_worker' OR p_worker IS NULL OR p_output IS NULL THEN RETURN false;END IF;
    UPDATE ca_studio.historical_validation_retired_candidate SET state='removed',lease_worker=NULL,lease_expires_at=NULL
      WHERE output_version_id=p_output AND state='queued' AND lease_worker=p_worker AND lease_expires_at>clock_timestamp();
    RETURN FOUND;
END
$retire$;
REVOKE ALL ON FUNCTION ca_studio.historical_validation_retire_finish(uuid,uuid) FROM PUBLIC,coreanalytics_app,coreanalytics_pipeline_worker;

-- Registered in the same transaction as the completed output. This invalidates
-- review of an older candidate immediately, before the comparison job starts.
CREATE FUNCTION ca_studio.historical_validation_output_arrived()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $trigger$
DECLARE target_dataset uuid; next_generation bigint; previous_candidate uuid; previous_active uuid;
BEGIN
    IF NEW.output_node_id <> 'output' THEN RETURN NEW; END IF;
    IF EXISTS(SELECT 1 FROM ca_studio.historical_validation_materialization WHERE run_id=NEW.run_id) THEN RETURN NEW; END IF;
    SELECT j.object_id INTO target_dataset FROM ca_studio.job_run j
    WHERE j.run_id=NEW.run_id AND j.object_type='DATASET' AND j.run_status='SUCCEEDED';
    IF target_dataset IS NULL THEN RETURN NEW; END IF;
    SELECT candidate_output_id,active_output_id INTO previous_candidate,previous_active
    FROM ca_studio.historical_validation_policy WHERE dataset_id=target_dataset FOR UPDATE;
    IF previous_candidate IS NOT NULL AND previous_candidate<>previous_active AND previous_candidate<>NEW.output_version_id THEN
        UPDATE ca_studio.pipeline_output SET historical_retired=true WHERE output_version_id=previous_candidate;
        INSERT INTO ca_studio.historical_validation_retired_candidate(output_version_id,dataset_id)
        VALUES(previous_candidate,target_dataset) ON CONFLICT DO NOTHING;
    END IF;
    UPDATE ca_studio.historical_validation_policy
    SET candidate_output_id=NEW.output_version_id, state='checking', generation=generation+1,
        lease_worker=NULL,lease_expires_at=NULL,updated_at=clock_timestamp()
    WHERE dataset_id=target_dataset AND active_output_id<>NEW.output_version_id
    RETURNING generation INTO next_generation;
    IF FOUND THEN
        INSERT INTO ca_studio.historical_validation_event(dataset_id,generation,candidate_output_id,action)
        VALUES(target_dataset,next_generation,NEW.output_version_id,'CHECKING');
    END IF;
    RETURN NEW;
END
$trigger$;
REVOKE ALL ON FUNCTION ca_studio.historical_validation_output_arrived() FROM PUBLIC,coreanalytics_app,coreanalytics_pipeline_worker;
CREATE TRIGGER historical_validation_output_arrived AFTER INSERT ON ca_studio.pipeline_output
FOR EACH ROW EXECUTE FUNCTION ca_studio.historical_validation_output_arrived();

-- On a protected dataset, never fall back to a newer successful output or a
-- BEAM snapshot if the pinned active output is unavailable: fail closed.
CREATE OR REPLACE FUNCTION ca_studio.c1_native_stored_snapshot(p_dataset uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $snapshot$
DECLARE approved uuid; protected boolean; result jsonb;
BEGIN
    SELECT true,active_output_id INTO protected,approved
    FROM ca_studio.historical_validation_policy WHERE dataset_id=p_dataset;
    IF coalesce(protected,false) THEN
        SELECT jsonb_build_object('output_version_id',o.output_version_id,'run_id',j.run_id,
            'output_node_id',o.output_node_id,'row_count',o.row_count,'schema_json',o.schema_json::text,
            'output_name',o.output_name,'finished_at',j.finished_at) INTO result
        FROM ca_studio.job_run j JOIN ca_studio.pipeline_output o ON o.run_id=j.run_id
        WHERE j.object_type='DATASET' AND j.object_id=p_dataset AND j.run_status='SUCCEEDED'
          AND o.output_version_id=approved AND o.output_node_id='output'
          AND ca_studio.c1_pipeline_bound_inputs_current(j.run_id,j.lease_generation);
        RETURN result;
    END IF;
    SELECT coalesce((
        SELECT jsonb_build_object('output_version_id',o.output_version_id,'run_id',j.run_id,
            'output_node_id',o.output_node_id,'row_count',o.row_count,'schema_json',o.schema_json::text,
            'output_name',o.output_name,'finished_at',j.finished_at)
        FROM ca_studio.job_run j JOIN ca_studio.pipeline_output o ON o.run_id=j.run_id
        WHERE j.object_type='DATASET' AND j.object_id=p_dataset AND j.run_status='SUCCEEDED'
          AND o.output_node_id='output' AND ca_studio.c1_pipeline_bound_inputs_current(j.run_id,j.lease_generation)
        ORDER BY j.finished_at DESC,j.run_id DESC LIMIT 1
    ),(
        SELECT verified.snapshot FROM ca_studio.beam_stored_snapshot_source verified
        JOIN ca_studio.object_catalog dataset ON dataset.object_type='DATASET' AND dataset.object_id=verified.dataset_id
        JOIN ca_studio.object_document native ON (native.object_type,native.object_id,native.version)
            =(dataset.object_type,dataset.object_id,dataset.current_version)
        WHERE dataset.object_id=p_dataset AND dataset.object_status='NATIVE_STORED_DATASET'
            AND native.document->>'source'='POSTGRES_NATIVE'
            AND native.document->>'beam_source_version'=verified.catalog_version::text
    )) INTO result;
    RETURN result;
END
$snapshot$;

-- Metadata-only events; row-level detail storage and retention must be provided
-- by the comparison job before this prototype is enabled for real datasets.
CREATE TABLE ca_studio.historical_validation_event (
    event_id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    dataset_id uuid NOT NULL REFERENCES ca_studio.historical_validation_policy(dataset_id),
    generation bigint NOT NULL,
    candidate_output_id uuid NOT NULL,
    action text NOT NULL CHECK (action IN ('CHECKING','PENDING','AUTO_APPROVED','APPROVED','REJECTED','ERROR')),
    actor_user_id uuid REFERENCES ca_identity.user_account(user_id),
    counts jsonb NOT NULL DEFAULT '{}'::jsonb,
    created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
REVOKE ALL ON ca_studio.historical_validation_event FROM PUBLIC,coreanalytics_app,coreanalytics_pipeline_worker;

-- Private, immutable delta receipts. The UUID addresses a file in a private
-- audit store; no client-provided filesystem path is accepted here. A receipt
-- becomes visible only in the same transaction as the successful lease CAS.
CREATE TABLE ca_studio.historical_validation_audit (
    audit_id uuid PRIMARY KEY,
    dataset_id uuid NOT NULL REFERENCES ca_studio.historical_validation_policy(dataset_id),
    active_output_id uuid NOT NULL REFERENCES ca_studio.pipeline_output(output_version_id),
    candidate_output_id uuid NOT NULL REFERENCES ca_studio.pipeline_output(output_version_id),
    comparison_generation bigint NOT NULL,
    sha256 text NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
    size_bytes bigint NOT NULL CHECK (size_bytes > 0),
    created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    UNIQUE(dataset_id,comparison_generation)
);
REVOKE ALL ON ca_studio.historical_validation_audit FROM PUBLIC,coreanalytics_app,coreanalytics_pipeline_worker;

-- Internal only: a signed, authorized gateway is required before granting any
-- application role execution rights to these functions.
CREATE FUNCTION ca_studio.historical_validation_complete(
    p_dataset uuid,p_active uuid,p_candidate uuid,p_generation bigint,p_counts jsonb
) RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $complete$
DECLARE changed boolean; next_generation bigint;
BEGIN
    IF jsonb_typeof(p_counts) IS DISTINCT FROM 'object'
       OR (SELECT count(*) FROM jsonb_object_keys(p_counts)) <> 3
       OR jsonb_typeof(p_counts->'added') IS DISTINCT FROM 'number'
       OR jsonb_typeof(p_counts->'removed') IS DISTINCT FROM 'number'
       OR jsonb_typeof(p_counts->'changed') IS DISTINCT FROM 'number'
       OR coalesce(p_counts->>'added','') !~ '^[0-9]{1,18}$'
       OR coalesce(p_counts->>'removed','') !~ '^[0-9]{1,18}$'
       OR coalesce(p_counts->>'changed','') !~ '^[0-9]{1,18}$' THEN
        RAISE EXCEPTION 'VALIDATION_COUNTS_INVALID';
    END IF;
    changed := (p_counts->>'added')::numeric + (p_counts->>'removed')::numeric + (p_counts->>'changed')::numeric > 0;
    UPDATE ca_studio.historical_validation_policy
    SET active_output_id=CASE WHEN changed THEN active_output_id ELSE candidate_output_id END,
        candidate_output_id=CASE WHEN changed THEN candidate_output_id ELSE NULL END,
        state=CASE WHEN changed THEN 'pending' ELSE 'ready' END,
        lease_worker=NULL,lease_expires_at=NULL,
        generation=generation+1,updated_at=clock_timestamp()
    WHERE dataset_id=p_dataset AND active_output_id=p_active AND candidate_output_id=p_candidate
      AND generation=p_generation AND state='checking'
    RETURNING generation INTO next_generation;
    IF NOT FOUND THEN RETURN false; END IF;
    INSERT INTO ca_studio.historical_validation_event(dataset_id,generation,candidate_output_id,action,counts)
    VALUES(p_dataset,next_generation,p_candidate,CASE WHEN changed THEN 'PENDING' ELSE 'AUTO_APPROVED' END,p_counts);
    RETURN true;
END
$complete$;
REVOKE ALL ON FUNCTION ca_studio.historical_validation_complete(uuid,uuid,uuid,bigint,jsonb) FROM PUBLIC,coreanalytics_app,coreanalytics_pipeline_worker;

CREATE FUNCTION ca_studio.historical_validation_decide(
    p_dataset uuid,p_actor uuid,p_candidate uuid,p_generation bigint,p_approve boolean
) RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $decision$
DECLARE next_generation bigint;
BEGIN
    IF p_approve IS NULL OR NOT EXISTS (SELECT 1 FROM ca_identity.user_account u
        WHERE u.user_id=p_actor AND u.is_active AND NOT u.is_locked) THEN RETURN false; END IF;
    UPDATE ca_studio.historical_validation_policy
    SET active_output_id=CASE WHEN p_approve THEN candidate_output_id ELSE active_output_id END,
        candidate_output_id=NULL,state='ready',generation=generation+1,updated_at=clock_timestamp()
    WHERE dataset_id=p_dataset AND reviewer_user_id=p_actor AND candidate_output_id=p_candidate
      AND generation=p_generation AND state='pending'
    RETURNING generation INTO next_generation;
    IF NOT FOUND THEN RETURN false; END IF;
    INSERT INTO ca_studio.historical_validation_event(dataset_id,generation,candidate_output_id,action,actor_user_id)
    VALUES(p_dataset,next_generation,p_candidate,CASE WHEN p_approve THEN 'APPROVED' ELSE 'REJECTED' END,p_actor);
    RETURN true;
END
$decision$;
REVOKE ALL ON FUNCTION ca_studio.historical_validation_decide(uuid,uuid,uuid,bigint,boolean) FROM PUBLIC,coreanalytics_app,coreanalytics_pipeline_worker;

-- The application role may only use signed requests; frontend clients never
-- receive the signing key and must not be allowed to submit comparison counts.
CREATE FUNCTION ca_studio.historical_validation_control(
    p_actor uuid,p_dataset uuid,p_epoch bigint,p_nonce uuid,p_payload text,p_signature text
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $control$
DECLARE secret bytea; context text; command jsonb; action text; acl jsonb; actor_role text;
    reviewer uuid; reviewer_acl jsonb; snap jsonb; schema_doc jsonb; keys text[]; field text;
    date_name text; grace integer; pol ca_studio.historical_validation_policy%ROWTYPE;
    result boolean; result_items jsonb; setup ca_studio.historical_validation_setup%ROWTYPE;
BEGIN
    IF current_database() <> 'coreanalytics' OR session_user <> 'coreanalytics_app'
       OR p_actor IS NULL OR p_dataset IS NULL OR p_nonce IS NULL OR p_epoch IS NULL
       OR abs(extract(epoch FROM clock_timestamp())-p_epoch)>30
       OR p_signature IS NULL OR p_signature !~ '^[a-f0-9]{64}$'
       OR p_payload IS NULL OR length(p_payload)>8192 THEN
        RETURN '{"success":false,"code":"VALIDATION_ACCESS_DENIED"}';
    END IF;
    SELECT s.secret INTO secret FROM ca_studio_preview.signing_secret s WHERE singleton=1;
    context:=p_actor::text||'|DATASET|'||p_dataset::text||'|'||p_epoch::text||'|'||p_nonce::text;
    IF secret IS NULL OR p_signature IS DISTINCT FROM encode(public.hmac(convert_to('historical-validation-v1|'||context||'|'||p_payload,'UTF8'),secret,'sha256'),'hex') THEN
        RETURN '{"success":false,"code":"VALIDATION_ACCESS_DENIED"}';
    END IF;
    command:=p_payload::jsonb; action:=command->>'action';
    IF jsonb_typeof(command) IS DISTINCT FROM 'object' OR action NOT IN ('VIEW','AUDIT','PREPARE','ENABLE','DECIDE') THEN
        RETURN '{"success":false,"code":"VALIDATION_INPUT_INVALID"}';
    END IF;
    acl:=ca_studio.c1_native_preview_read(p_actor,'DATASET',p_dataset,p_epoch,p_nonce,
         encode(public.hmac(convert_to(context,'UTF8'),secret,'sha256'),'hex'));
    actor_role:=acl#>>'{data,0,effective_role}';
    IF acl->>'success' IS DISTINCT FROM 'true' OR actor_role IS NULL THEN
        RETURN '{"success":false,"code":"VALIDATION_ACCESS_DENIED"}';
    END IF;
    IF action='VIEW' THEN
        IF (SELECT count(*) FROM jsonb_object_keys(command))<>1 THEN RETURN '{"success":false,"code":"VALIDATION_INPUT_INVALID"}'; END IF;
        SELECT * INTO pol FROM ca_studio.historical_validation_policy WHERE dataset_id=p_dataset;
        IF NOT FOUND THEN
            SELECT * INTO setup FROM ca_studio.historical_validation_setup WHERE dataset_id=p_dataset;
            IF NOT FOUND THEN RETURN '{"success":true,"data":null}'; END IF;
            IF actor_role <> 'OWNER' AND setup.reviewer_user_id<>p_actor THEN RETURN '{"success":false,"code":"VALIDATION_ACCESS_DENIED"}'; END IF;
            RETURN jsonb_build_object('success',true,'data',jsonb_build_object('state','setup_'||setup.status,
                'keys',setup.key_columns,'date_column',setup.date_column,'generation',setup.generation,'events','[]'::jsonb,'can_decide',false));
        END IF;
        IF actor_role NOT IN ('OWNER','ADMIN') AND pol.reviewer_user_id<>p_actor THEN RETURN '{"success":false,"code":"VALIDATION_ACCESS_DENIED"}'; END IF;
        SELECT coalesce(jsonb_agg(to_jsonb(e) ORDER BY e.event_id DESC),'[]'::jsonb) INTO result_items
        FROM (SELECT ev.event_id,ev.generation,ev.candidate_output_id,ev.action,ev.actor_user_id,ev.counts,ev.created_at,au.audit_id
              FROM ca_studio.historical_validation_event ev LEFT JOIN ca_studio.historical_validation_audit au
                ON au.dataset_id=ev.dataset_id AND au.comparison_generation=ev.generation-1 AND au.candidate_output_id=ev.candidate_output_id
              WHERE ev.dataset_id=p_dataset ORDER BY ev.event_id DESC LIMIT 50) e;
        RETURN jsonb_build_object('success',true,'data',jsonb_build_object('dataset_id',pol.dataset_id,
          'keys',pol.key_columns,'date_column',pol.date_column,'grace_days',pol.grace_days,
          'reviewer_user_id',pol.reviewer_user_id,'active_output_id',pol.active_output_id,
          'candidate_output_id',pol.candidate_output_id,'state',pol.state,'generation',pol.generation,
          'can_decide',(pol.reviewer_user_id=p_actor),'updated_at',pol.updated_at,'events',result_items));
    END IF;
    IF action='AUDIT' THEN
        IF (SELECT count(*) FROM jsonb_object_keys(command))<>2 OR jsonb_typeof(command->'audit_id') IS DISTINCT FROM 'string' THEN
            RETURN '{"success":false,"code":"VALIDATION_INPUT_INVALID"}';
        END IF;
        SELECT * INTO pol FROM ca_studio.historical_validation_policy WHERE dataset_id=p_dataset;
        IF NOT FOUND OR (actor_role NOT IN ('OWNER','ADMIN') AND pol.reviewer_user_id<>p_actor) THEN
            RETURN '{"success":false,"code":"VALIDATION_ACCESS_DENIED"}';
        END IF;
        SELECT jsonb_build_object('audit_id',audit_id,'sha256',sha256,'size_bytes',size_bytes) INTO result_items
        FROM ca_studio.historical_validation_audit WHERE dataset_id=p_dataset AND audit_id=(command->>'audit_id')::uuid;
        IF result_items IS NULL THEN RETURN '{"success":false,"code":"VALIDATION_AUDIT_NOT_FOUND"}'; END IF;
        RETURN jsonb_build_object('success',true,'data',result_items);
    END IF;
    IF action IN ('ENABLE','PREPARE') THEN
        IF actor_role <> 'OWNER' OR (SELECT count(*) FROM jsonb_object_keys(command))<>5
           OR jsonb_typeof(command->'keys') IS DISTINCT FROM 'array'
           OR jsonb_typeof(command->'date_column') IS DISTINCT FROM 'string'
           OR jsonb_typeof(command->'grace_days') IS DISTINCT FROM 'number'
           OR jsonb_typeof(command->'reviewer_user_id') IS DISTINCT FROM 'string'
           OR coalesce(command->>'grace_days','') !~ '^[0-9]{1,4}$' THEN
            RETURN '{"success":false,"code":"VALIDATION_INPUT_INVALID"}';
        END IF;
        grace:=(command->>'grace_days')::integer; date_name:=command->>'date_column'; reviewer:=(command->>'reviewer_user_id')::uuid;
        IF grace>3650 OR length(date_name) NOT BETWEEN 1 AND 128 OR jsonb_array_length(command->'keys') NOT BETWEEN 1 AND 8
           OR EXISTS (SELECT 1 FROM jsonb_array_elements(command->'keys') item WHERE jsonb_typeof(item)<>'string') THEN
            RETURN '{"success":false,"code":"VALIDATION_INPUT_INVALID"}';
        END IF;
        SELECT array_agg(value) INTO keys FROM jsonb_array_elements_text(command->'keys') value;
        IF EXISTS (SELECT 1 FROM unnest(keys) k WHERE length(k) NOT BETWEEN 1 AND 128)
           OR (SELECT count(DISTINCT k) FROM unnest(keys) k)<>cardinality(keys) THEN
            RETURN '{"success":false,"code":"VALIDATION_INPUT_INVALID"}';
        END IF;
        reviewer_acl:=ca_studio.c1_native_preview_read(reviewer,'DATASET',p_dataset,p_epoch,p_nonce,
            encode(public.hmac(convert_to(reviewer::text||'|DATASET|'||p_dataset::text||'|'||p_epoch::text||'|'||p_nonce::text,'UTF8'),secret,'sha256'),'hex'));
        IF reviewer_acl->>'success' IS DISTINCT FROM 'true' OR reviewer_acl#>>'{data,0,effective_role}' IS NULL THEN
            RETURN '{"success":false,"code":"VALIDATION_REVIEWER_NO_ACCESS"}';
        END IF;
        IF EXISTS(SELECT 1 FROM ca_studio.row_access_policy WHERE dataset_id=p_dataset AND enabled) THEN
            RETURN '{"success":false,"code":"VALIDATION_ROW_POLICY_UNSUPPORTED"}';
        END IF;
        IF NOT EXISTS(SELECT 1 FROM ca_studio.historical_validation_worker_health WHERE last_seen > clock_timestamp()-interval '2 minutes') THEN
            RETURN '{"success":false,"code":"VALIDATION_WORKER_UNAVAILABLE"}';
        END IF;
        -- Serializes policy activation against output INSERT/trigger.
        LOCK TABLE ca_studio.pipeline_output IN SHARE ROW EXCLUSIVE MODE;
        IF abs(extract(epoch FROM clock_timestamp())-p_epoch)>30 THEN
            RETURN '{"success":false,"code":"VALIDATION_ACCESS_DENIED"}';
        END IF;
        IF EXISTS(SELECT 1 FROM ca_studio.historical_validation_policy WHERE dataset_id=p_dataset) THEN
            RETURN '{"success":false,"code":"VALIDATION_ALREADY_ENABLED"}';
        END IF;
        snap:=ca_studio.c1_native_stored_snapshot(p_dataset);
        IF snap IS NULL OR NOT EXISTS(SELECT 1 FROM ca_studio.pipeline_output o JOIN ca_studio.job_run j ON j.run_id=o.run_id
              WHERE o.output_version_id=(snap->>'output_version_id')::uuid AND j.object_type='DATASET' AND j.object_id=p_dataset) THEN
            RETURN '{"success":false,"code":"VALIDATION_BASELINE_UNAVAILABLE"}';
        END IF;
        schema_doc:=(snap->>'schema_json')::jsonb;
        IF jsonb_typeof(schema_doc->'fields') IS DISTINCT FROM 'array'
           OR EXISTS(SELECT 1 FROM unnest(keys) k WHERE NOT EXISTS(SELECT 1 FROM jsonb_array_elements(schema_doc->'fields') f WHERE f->>'name'=k))
           OR NOT EXISTS(SELECT 1 FROM jsonb_array_elements(schema_doc->'fields') f WHERE f->>'name'=date_name AND lower(f->>'type') IN ('date','timestamp','timestamp_ntz')) THEN
            RETURN '{"success":false,"code":"VALIDATION_COLUMN_INVALID"}';
        END IF;
        INSERT INTO ca_studio.access_request_nonce VALUES(p_nonce,to_timestamp(p_epoch+31)) ON CONFLICT DO NOTHING;
        IF NOT FOUND THEN RETURN '{"success":false,"code":"VALIDATION_REPLAY_REJECTED"}'; END IF;
        IF action='PREPARE' THEN
            INSERT INTO ca_studio.historical_validation_setup(dataset_id,requested_by,reviewer_user_id,key_columns,date_column,grace_days,baseline_output_id,status)
            VALUES(p_dataset,p_actor,reviewer,keys,date_name,grace,(snap->>'output_version_id')::uuid,'queued')
            ON CONFLICT(dataset_id) DO UPDATE SET requested_by=EXCLUDED.requested_by,reviewer_user_id=EXCLUDED.reviewer_user_id,
              key_columns=EXCLUDED.key_columns,date_column=EXCLUDED.date_column,grace_days=EXCLUDED.grace_days,
              baseline_output_id=EXCLUDED.baseline_output_id,status='queued',generation=ca_studio.historical_validation_setup.generation+1,
              lease_worker=NULL,lease_expires_at=NULL,updated_at=clock_timestamp()
            WHERE ca_studio.historical_validation_setup.status='error';
            IF NOT FOUND THEN RETURN '{"success":false,"code":"VALIDATION_SETUP_IN_PROGRESS"}'; END IF;
            RETURN '{"success":true,"data":{"state":"setup_queued"}}';
        END IF;
        INSERT INTO ca_studio.historical_validation_policy(dataset_id,key_columns,date_column,grace_days,reviewer_user_id,active_output_id)
        VALUES(p_dataset,keys,date_name,grace,reviewer,(snap->>'output_version_id')::uuid);
        RETURN jsonb_build_object('success',true,'data',jsonb_build_object('state','ready','active_output_id',snap->>'output_version_id'));
    END IF;
    IF action='DECIDE' THEN
        IF abs(extract(epoch FROM clock_timestamp())-p_epoch)>30 THEN RETURN '{"success":false,"code":"VALIDATION_ACCESS_DENIED"}'; END IF;
        IF (SELECT count(*) FROM jsonb_object_keys(command))<>4 OR jsonb_typeof(command->'approve') IS DISTINCT FROM 'boolean'
           OR coalesce(command->>'generation','') !~ '^[0-9]{1,18}$' THEN RETURN '{"success":false,"code":"VALIDATION_INPUT_INVALID"}'; END IF;
        INSERT INTO ca_studio.access_request_nonce VALUES(p_nonce,to_timestamp(p_epoch+31)) ON CONFLICT DO NOTHING;
        IF NOT FOUND THEN RETURN '{"success":false,"code":"VALIDATION_REPLAY_REJECTED"}'; END IF;
        result:=ca_studio.historical_validation_decide(p_dataset,p_actor,(command->>'candidate_output_id')::uuid,(command->>'generation')::bigint,(command->>'approve')::boolean);
        IF NOT result THEN RETURN '{"success":false,"code":"VALIDATION_DECISION_CONFLICT"}'; END IF;
        RETURN '{"success":true}';
    END IF;
    RETURN '{"success":false,"code":"VALIDATION_INPUT_INVALID"}';
EXCEPTION WHEN data_exception THEN RETURN '{"success":false,"code":"VALIDATION_INPUT_INVALID"}';
END
$control$;
REVOKE ALL ON FUNCTION ca_studio.historical_validation_control(uuid,uuid,bigint,uuid,text,text) FROM PUBLIC,coreanalytics_app,coreanalytics_pipeline_worker;
-- Grant deliberately withheld until backend authorization, comparison worker,
-- retention, and end-to-end tests are complete.

-- Prototype lease operations for a dedicated comparison worker. Execution
-- grants remain withheld until artifact pinning and worker runtime are ready.
CREATE FUNCTION ca_studio.historical_validation_claim(p_worker uuid,p_lease_seconds integer)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $claim$
DECLARE pol ca_studio.historical_validation_policy%ROWTYPE; setup ca_studio.historical_validation_setup%ROWTYPE; old_output record; new_output record;
BEGIN
    IF session_user <> 'coreanalytics_pipeline_worker' OR p_worker IS NULL
       OR p_lease_seconds IS NULL OR p_lease_seconds NOT BETWEEN 30 AND 600 THEN
        RETURN '{"success":false,"code":"VALIDATION_ACCESS_DENIED"}';
    END IF;
    SELECT * INTO setup FROM ca_studio.historical_validation_setup
    WHERE status='queued' OR (status='checking' AND lease_expires_at<clock_timestamp())
    ORDER BY updated_at,dataset_id FOR UPDATE SKIP LOCKED LIMIT 1;
    IF FOUND THEN
        SELECT o.output_version_id,o.run_id,o.output_node_id,o.row_count,o.schema_json,j.finished_at
        INTO old_output FROM ca_studio.pipeline_output o JOIN ca_studio.job_run j ON j.run_id=o.run_id
        WHERE o.output_version_id=setup.baseline_output_id AND j.object_type='DATASET' AND j.object_id=setup.dataset_id
          AND j.run_status='SUCCEEDED' AND o.output_node_id='output'
          AND ca_studio.c1_pipeline_bound_inputs_current(j.run_id,j.lease_generation);
        IF NOT FOUND THEN
            UPDATE ca_studio.historical_validation_setup SET status='error',lease_worker=NULL,lease_expires_at=NULL,updated_at=clock_timestamp() WHERE dataset_id=setup.dataset_id;
            RETURN '{"success":true,"data":null}';
        END IF;
        UPDATE ca_studio.historical_validation_setup SET status='checking',lease_worker=p_worker,
            lease_expires_at=clock_timestamp()+make_interval(secs=>p_lease_seconds),updated_at=clock_timestamp() WHERE dataset_id=setup.dataset_id;
        RETURN jsonb_build_object('success',true,'data',jsonb_build_object('mode','setup','dataset_id',setup.dataset_id,
            'generation',setup.generation,'keys',setup.key_columns,'date_column',setup.date_column,
            'cutoff',((old_output.finished_at AT TIME ZONE 'Asia/Jakarta')::date-setup.grace_days)::text,
            'active',to_jsonb(old_output),'candidate',to_jsonb(old_output)));
    END IF;
    SELECT * INTO pol FROM ca_studio.historical_validation_policy
    WHERE state='checking' AND (lease_expires_at IS NULL OR lease_expires_at<clock_timestamp())
    ORDER BY updated_at,dataset_id FOR UPDATE SKIP LOCKED LIMIT 1;
    IF NOT FOUND THEN RETURN '{"success":true,"data":null}'; END IF;
    SELECT o.output_version_id,o.run_id,o.output_node_id,o.row_count,o.schema_json,j.finished_at
    INTO old_output FROM ca_studio.pipeline_output o JOIN ca_studio.job_run j ON j.run_id=o.run_id
    WHERE o.output_version_id=pol.active_output_id AND j.object_type='DATASET'
      AND j.object_id=pol.dataset_id AND j.run_status='SUCCEEDED' AND o.output_node_id='output'
      AND ca_studio.c1_pipeline_bound_inputs_current(j.run_id,j.lease_generation);
    IF NOT FOUND THEN RETURN '{"success":false,"code":"VALIDATION_ACTIVE_UNAVAILABLE"}'; END IF;
    SELECT o.output_version_id,o.run_id,o.output_node_id,o.row_count,o.schema_json,j.finished_at
    INTO new_output FROM ca_studio.pipeline_output o JOIN ca_studio.job_run j ON j.run_id=o.run_id
    WHERE o.output_version_id=pol.candidate_output_id AND j.object_type='DATASET'
      AND j.object_id=pol.dataset_id AND j.run_status='SUCCEEDED' AND o.output_node_id='output'
      AND ca_studio.c1_pipeline_bound_inputs_current(j.run_id,j.lease_generation);
    IF NOT FOUND THEN RETURN '{"success":false,"code":"VALIDATION_CANDIDATE_UNAVAILABLE"}'; END IF;
    UPDATE ca_studio.historical_validation_policy SET lease_worker=p_worker,
        lease_expires_at=clock_timestamp()+make_interval(secs=>p_lease_seconds)
    WHERE dataset_id=pol.dataset_id;
    RETURN jsonb_build_object('success',true,'data',jsonb_build_object('dataset_id',pol.dataset_id,
        'generation',pol.generation,'keys',pol.key_columns,'date_column',pol.date_column,
        'cutoff',((new_output.finished_at AT TIME ZONE 'Asia/Jakarta')::date-pol.grace_days)::text,
        'active',to_jsonb(old_output),'candidate',to_jsonb(new_output)));
END
$claim$;
REVOKE ALL ON FUNCTION ca_studio.historical_validation_claim(uuid,integer) FROM PUBLIC,coreanalytics_app,coreanalytics_pipeline_worker;

CREATE FUNCTION ca_studio.historical_validation_setup_heartbeat(p_dataset uuid,p_generation bigint,p_worker uuid,p_lease_seconds integer)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $heartbeat$
BEGIN
    IF session_user<>'coreanalytics_pipeline_worker' OR p_worker IS NULL OR p_lease_seconds IS NULL OR p_lease_seconds NOT BETWEEN 30 AND 600 THEN RETURN false; END IF;
    UPDATE ca_studio.historical_validation_setup SET lease_expires_at=clock_timestamp()+make_interval(secs=>p_lease_seconds)
    WHERE dataset_id=p_dataset AND generation=p_generation AND status='checking' AND lease_worker=p_worker AND lease_expires_at>clock_timestamp();
    RETURN FOUND;
END
$heartbeat$;
REVOKE ALL ON FUNCTION ca_studio.historical_validation_setup_heartbeat(uuid,bigint,uuid,integer) FROM PUBLIC,coreanalytics_app,coreanalytics_pipeline_worker;

-- Worker sessions cannot call the app-only signed preview function. Recheck
-- its active-user, Data Studio menu and object visibility rules directly.
CREATE FUNCTION ca_studio.historical_validation_user_visible(p_user uuid,p_dataset uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $visible$
 SELECT EXISTS(SELECT 1 FROM ca_identity.user_account u WHERE u.user_id=p_user AND u.is_active AND NOT u.is_locked)
 AND EXISTS(SELECT 1 FROM ca_identity.user_group_member m JOIN ca_identity.user_group g ON g.group_id=m.group_id AND g.is_active
   JOIN ca_identity.group_menu_access ga ON ga.group_id=g.group_id AND ga.can_view
   JOIN ca_identity.menu mn ON mn.menu_id=ga.menu_id AND mn.is_active WHERE m.user_id=p_user AND mn.menu_code='DATA_STUDIO')
 AND EXISTS(SELECT 1 FROM ca_studio.object_catalog c JOIN ca_studio.object_owner o ON (o.object_type,o.object_id)=(c.object_type,c.object_id)
   WHERE c.object_type='DATASET' AND c.object_id=p_dataset AND (o.owner_user_id=p_user
   OR EXISTS(SELECT 1 FROM ca_identity.user_group_member m JOIN ca_identity.user_group g ON g.group_id=m.group_id AND g.is_active
             JOIN ca_studio.object_admin_group ag ON ag.group_id=g.group_id WHERE m.user_id=p_user)
   OR EXISTS(SELECT 1 FROM ca_studio.object_share sh WHERE sh.object_type='DATASET' AND sh.object_id=p_dataset AND sh.access_role IN ('VIEWER','EDITOR')
       AND ((sh.principal_type='USER' AND sh.principal_id=p_user) OR (sh.principal_type='GROUP' AND EXISTS
         (SELECT 1 FROM ca_identity.user_group_member m JOIN ca_identity.user_group g ON g.group_id=m.group_id AND g.is_active WHERE m.user_id=p_user AND m.group_id=sh.principal_id))))));
$visible$;
REVOKE ALL ON FUNCTION ca_studio.historical_validation_user_visible(uuid,uuid) FROM PUBLIC,coreanalytics_app,coreanalytics_pipeline_worker;

CREATE FUNCTION ca_studio.historical_validation_setup_finish(p_dataset uuid,p_generation bigint,p_worker uuid,p_ok boolean)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $finish$
DECLARE s ca_studio.historical_validation_setup%ROWTYPE; snap jsonb;
BEGIN
    IF session_user<>'coreanalytics_pipeline_worker' OR p_worker IS NULL OR p_ok IS NULL THEN RETURN false; END IF;
    SELECT * INTO s FROM ca_studio.historical_validation_setup WHERE dataset_id=p_dataset AND generation=p_generation
      AND status='checking' AND lease_worker=p_worker AND lease_expires_at>clock_timestamp() FOR UPDATE;
    IF NOT FOUND THEN RETURN false; END IF;
    IF p_ok THEN
        LOCK TABLE ca_studio.pipeline_output IN SHARE ROW EXCLUSIVE MODE;
        snap:=ca_studio.c1_native_stored_snapshot(p_dataset);
        IF snap->>'output_version_id'=s.baseline_output_id::text
           AND ca_studio.historical_validation_user_visible(s.requested_by,p_dataset)
           AND EXISTS(SELECT 1 FROM ca_studio.object_owner WHERE object_type='DATASET' AND object_id=p_dataset AND owner_user_id=s.requested_by)
           AND ca_studio.historical_validation_user_visible(s.reviewer_user_id,p_dataset)
           AND NOT EXISTS(SELECT 1 FROM ca_studio.row_access_policy WHERE dataset_id=p_dataset AND enabled)
           AND NOT EXISTS(SELECT 1 FROM ca_studio.historical_validation_policy WHERE dataset_id=p_dataset) THEN
            INSERT INTO ca_studio.historical_validation_policy(dataset_id,key_columns,date_column,grace_days,reviewer_user_id,active_output_id)
            VALUES(p_dataset,s.key_columns,s.date_column,s.grace_days,s.reviewer_user_id,s.baseline_output_id);
            DELETE FROM ca_studio.historical_validation_setup WHERE dataset_id=p_dataset;
            RETURN true;
        END IF;
    END IF;
    UPDATE ca_studio.historical_validation_setup SET status='error',lease_worker=NULL,lease_expires_at=NULL,updated_at=clock_timestamp() WHERE dataset_id=p_dataset;
    RETURN false;
END
$finish$;
REVOKE ALL ON FUNCTION ca_studio.historical_validation_setup_finish(uuid,bigint,uuid,boolean) FROM PUBLIC,coreanalytics_app,coreanalytics_pipeline_worker;

CREATE FUNCTION ca_studio.historical_validation_heartbeat(p_dataset uuid,p_candidate uuid,p_generation bigint,p_worker uuid,p_lease_seconds integer)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $heartbeat$
BEGIN
    IF session_user <> 'coreanalytics_pipeline_worker' OR p_worker IS NULL OR p_lease_seconds IS NULL OR p_lease_seconds NOT BETWEEN 30 AND 600 THEN RETURN false; END IF;
    UPDATE ca_studio.historical_validation_policy SET lease_expires_at=clock_timestamp()+make_interval(secs=>p_lease_seconds)
    WHERE dataset_id=p_dataset AND candidate_output_id=p_candidate AND generation=p_generation
      AND state='checking' AND lease_worker=p_worker AND lease_expires_at>clock_timestamp();
    RETURN FOUND;
END
$heartbeat$;
REVOKE ALL ON FUNCTION ca_studio.historical_validation_heartbeat(uuid,uuid,bigint,uuid,integer) FROM PUBLIC,coreanalytics_app,coreanalytics_pipeline_worker;

CREATE FUNCTION ca_studio.historical_validation_worker_fail(p_dataset uuid,p_candidate uuid,p_generation bigint,p_worker uuid)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $fail$
DECLARE next_generation bigint;
BEGIN
    IF session_user <> 'coreanalytics_pipeline_worker' OR p_worker IS NULL THEN RETURN false; END IF;
    UPDATE ca_studio.historical_validation_policy SET state='error',lease_worker=NULL,lease_expires_at=NULL,
       generation=generation+1,updated_at=clock_timestamp()
    WHERE dataset_id=p_dataset AND candidate_output_id=p_candidate AND generation=p_generation
      AND state='checking' AND lease_worker=p_worker AND lease_expires_at>clock_timestamp()
    RETURNING generation INTO next_generation;
    IF NOT FOUND THEN RETURN false; END IF;
    INSERT INTO ca_studio.historical_validation_event(dataset_id,generation,candidate_output_id,action)
    VALUES(p_dataset,next_generation,p_candidate,'ERROR');
    RETURN true;
END
$fail$;
REVOKE ALL ON FUNCTION ca_studio.historical_validation_worker_fail(uuid,uuid,bigint,uuid) FROM PUBLIC,coreanalytics_app,coreanalytics_pipeline_worker;

CREATE FUNCTION ca_studio.historical_validation_worker_complete(p_dataset uuid,p_active uuid,p_candidate uuid,p_generation bigint,p_worker uuid,p_counts jsonb,p_audit uuid,p_sha256 text,p_size bigint,p_review_run uuid,p_review_output uuid,p_review_rows bigint)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $complete$
DECLARE has_changes boolean; source_run uuid;
BEGIN
    IF session_user <> 'coreanalytics_pipeline_worker' OR p_worker IS NULL OR p_audit IS NULL
       OR p_sha256 IS NULL OR p_sha256 !~ '^[0-9a-f]{64}$' OR p_size IS NULL OR p_size<=0
       OR p_review_run IS NULL OR p_review_output IS NULL OR p_review_rows IS NULL OR p_review_rows<0 THEN RETURN false; END IF;
    PERFORM 1 FROM ca_studio.historical_validation_policy WHERE dataset_id=p_dataset AND active_output_id=p_active
      AND candidate_output_id=p_candidate AND generation=p_generation AND state='checking'
      AND lease_worker=p_worker AND lease_expires_at>clock_timestamp() FOR UPDATE;
    IF NOT FOUND THEN RETURN false; END IF;
    IF (SELECT count(*) FROM ca_studio.pipeline_output o JOIN ca_studio.job_run j ON j.run_id=o.run_id
        WHERE o.output_version_id IN (p_active,p_candidate) AND j.object_type='DATASET' AND j.object_id=p_dataset
          AND j.run_status='SUCCEEDED' AND o.output_node_id='output'
          AND ca_studio.c1_pipeline_bound_inputs_current(j.run_id,j.lease_generation)) <> 2 THEN
        RETURN false;
    END IF;
    -- Validate counts before inserting any materialization. Internal complete
    -- performs strict JSON validation and the lease CAS in this transaction.
    IF NOT ca_studio.historical_validation_complete(p_dataset,p_active,p_candidate,p_generation,p_counts) THEN RETURN false; END IF;
    has_changes := (p_counts->>'added')::numeric+(p_counts->>'removed')::numeric+(p_counts->>'changed')::numeric>0;
    IF has_changes THEN
        SELECT run_id INTO source_run FROM ca_studio.pipeline_output WHERE output_version_id=p_candidate;
        INSERT INTO ca_studio.historical_validation_materialization(run_id,dataset_id,candidate_output_id)
        VALUES(p_review_run,p_dataset,p_candidate);
        INSERT INTO ca_studio.job_run(run_id,object_type,object_id,requested_by,run_status,pipeline_version,lease_generation,finished_at)
        SELECT p_review_run,object_type,object_id,requested_by,'SUCCEEDED',pipeline_version,lease_generation,finished_at
        FROM ca_studio.job_run WHERE run_id=source_run;
        INSERT INTO ca_studio.pipeline_source_snapshot(run_id,dataset_id,lease_generation,protected,authorization_token)
        SELECT p_review_run,dataset_id,lease_generation,protected,authorization_token
        FROM ca_studio.pipeline_source_snapshot WHERE run_id=source_run;
        INSERT INTO ca_studio.pipeline_output(output_version_id,run_id,output_node_id,output_name,storage_path,row_count,schema_json)
        SELECT p_review_output,p_review_run,'output',output_name,p_review_run::text||'/output-0',p_review_rows,schema_json
        FROM ca_studio.pipeline_output WHERE output_version_id=p_candidate;
        IF NOT EXISTS(SELECT 1 FROM ca_studio.job_run j WHERE j.run_id=p_review_run AND ca_studio.c1_pipeline_bound_inputs_current(j.run_id,j.lease_generation)) THEN
            RAISE EXCEPTION 'VALIDATION_REVIEW_INPUT_INVALID';
        END IF;
        UPDATE ca_studio.historical_validation_policy SET active_output_id=p_review_output WHERE dataset_id=p_dataset;
    END IF;
    INSERT INTO ca_studio.historical_validation_audit(audit_id,dataset_id,active_output_id,candidate_output_id,comparison_generation,sha256,size_bytes)
    VALUES(p_audit,p_dataset,p_active,p_candidate,p_generation,p_sha256,p_size);
    RETURN true;
END
$complete$;
REVOKE ALL ON FUNCTION ca_studio.historical_validation_worker_complete(uuid,uuid,uuid,bigint,uuid,jsonb,uuid,text,bigint,uuid,uuid,bigint) FROM PUBLIC,coreanalytics_app,coreanalytics_pipeline_worker;
