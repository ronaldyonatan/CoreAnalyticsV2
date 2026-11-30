-- Worker runtime queue and fencing state. This migration does not enable a
-- scheduler or grant access to the application role.
ALTER TABLE ca_studio.job_run
    ADD COLUMN pipeline_version integer,
    ADD COLUMN worker_id uuid,
    ADD COLUMN lease_generation bigint NOT NULL DEFAULT 0 CHECK (lease_generation >= 0),
    ADD COLUMN lease_expires_at timestamptz,
    ADD COLUMN cancel_requested boolean NOT NULL DEFAULT false,
    ADD COLUMN error_code varchar(64),
    ADD CONSTRAINT c1_pipeline_job_version_fk
        FOREIGN KEY (object_type,object_id,pipeline_version)
        REFERENCES ca_studio.object_document(object_type,object_id,version),
    ADD CONSTRAINT c1_pipeline_lease_pair
        CHECK ((worker_id IS NULL) = (lease_expires_at IS NULL));
CREATE UNIQUE INDEX c1_pipeline_job_request
    ON ca_studio.job_run(requested_by,request_id) WHERE request_id IS NOT NULL;
CREATE INDEX c1_pipeline_job_claim
    ON ca_studio.job_run(submitted_at,run_id) WHERE run_status='QUEUED';

CREATE FUNCTION ca_studio.c1_pipeline_claim(p_worker uuid,p_lease_seconds integer)
RETURNS TABLE(run_id uuid,lease_generation bigint,requested_by uuid,object_id uuid,pipeline_version integer)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $claim$
BEGIN
    IF p_worker IS NULL OR p_lease_seconds IS NULL OR p_lease_seconds NOT BETWEEN 5 AND 300 THEN
        RAISE EXCEPTION 'PIPELINE_CLAIM_INVALID';
    END IF;
    RETURN QUERY
    WITH candidate AS (
        SELECT j.run_id FROM ca_studio.job_run j
        WHERE j.object_type='PIPELINE' AND j.run_status='QUEUED'
            AND NOT j.cancel_requested AND j.pipeline_version IS NOT NULL
        ORDER BY j.submitted_at,j.run_id FOR UPDATE SKIP LOCKED LIMIT 1
    )
    UPDATE ca_studio.job_run j SET run_status='RUNNING',worker_id=p_worker,
        lease_generation=j.lease_generation+1,
        lease_expires_at=clock_timestamp()+make_interval(secs=>p_lease_seconds),
        started_at=coalesce(j.started_at,clock_timestamp())
    FROM candidate c WHERE j.run_id=c.run_id
    RETURNING j.run_id,j.lease_generation,j.requested_by,j.object_id,j.pipeline_version;
END
$claim$;

CREATE FUNCTION ca_studio.c1_pipeline_heartbeat(p_run uuid,p_worker uuid,p_generation bigint,p_lease_seconds integer)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $heartbeat$
DECLARE v_cancel boolean;
BEGIN
    IF p_run IS NULL OR p_worker IS NULL OR p_generation IS NULL OR p_lease_seconds IS NULL OR p_lease_seconds NOT BETWEEN 5 AND 300 THEN
        RAISE EXCEPTION 'PIPELINE_HEARTBEAT_INVALID';
    END IF;
    UPDATE ca_studio.job_run SET lease_expires_at=clock_timestamp()+make_interval(secs=>p_lease_seconds)
    WHERE run_id=p_run AND run_status='RUNNING' AND worker_id=p_worker
        AND lease_generation=p_generation AND lease_expires_at>clock_timestamp()
    RETURNING cancel_requested INTO STRICT v_cancel;
    RETURN v_cancel;
EXCEPTION WHEN no_data_found THEN
    RAISE EXCEPTION 'PIPELINE_LEASE_LOST';
END
$heartbeat$;

REVOKE ALL ON FUNCTION ca_studio.c1_pipeline_claim(uuid,integer) FROM PUBLIC, coreanalytics_app;
REVOKE ALL ON FUNCTION ca_studio.c1_pipeline_heartbeat(uuid,uuid,bigint,integer) FROM PUBLIC, coreanalytics_app;

-- The worker may finish only its currently leased attempt. A cancellation
-- accepted before completion prevents successful output publication.
CREATE TABLE ca_studio.pipeline_output (
    output_version_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    run_id uuid NOT NULL REFERENCES ca_studio.job_run(run_id),
    output_node_id text NOT NULL CHECK (length(output_node_id) BETWEEN 1 AND 80),
    output_name text NOT NULL CHECK (length(btrim(output_name)) BETWEEN 1 AND 150),
    storage_path text NOT NULL,
    row_count bigint NOT NULL CHECK (row_count>=0),
    schema_json jsonb NOT NULL CHECK (jsonb_typeof(schema_json)='object'),
    created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    UNIQUE (run_id,output_node_id)
);
REVOKE ALL ON ca_studio.pipeline_output FROM PUBLIC, coreanalytics_app;

CREATE FUNCTION ca_studio.c1_pipeline_complete(
    p_run uuid,p_worker uuid,p_generation bigint,p_status text,p_manifest jsonb,p_error text
) RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $complete$
DECLARE
    v_status text;
    v_output jsonb;
    v_path text;
    v_index integer := 0;
BEGIN
    IF p_run IS NULL OR p_worker IS NULL OR p_generation IS NULL
       OR p_status IS NULL OR p_status NOT IN ('SUCCEEDED','FAILED','CANCELLED')
       OR (p_manifest IS NOT NULL AND (jsonb_typeof(p_manifest)<>'object'
           OR octet_length(p_manifest::text)>1048576))
       OR (p_error IS NOT NULL AND p_error !~ '^[A-Z][A-Z0-9_]{1,63}$')
       OR (p_status='SUCCEEDED' AND (p_manifest IS NULL OR p_error IS NOT NULL
           OR jsonb_typeof(p_manifest->'outputs') IS DISTINCT FROM 'array'
           OR jsonb_array_length(p_manifest->'outputs')>6))
       OR (p_status<>'SUCCEEDED' AND p_manifest IS NOT NULL) THEN
        RAISE EXCEPTION 'PIPELINE_COMPLETION_INVALID';
    END IF;
    UPDATE ca_studio.job_run SET
        run_status=CASE WHEN cancel_requested THEN 'CANCELLED' ELSE p_status END,
        result_manifest=CASE WHEN cancel_requested THEN NULL ELSE p_manifest END,
        error_code=CASE WHEN cancel_requested THEN NULL ELSE p_error END,
        worker_id=NULL,lease_expires_at=NULL,finished_at=clock_timestamp()
    WHERE run_id=p_run AND object_type='PIPELINE' AND run_status='RUNNING'
        AND worker_id=p_worker AND lease_generation=p_generation
        AND lease_expires_at>clock_timestamp()
    RETURNING run_status INTO v_status;
    IF NOT FOUND THEN RAISE EXCEPTION 'PIPELINE_LEASE_LOST'; END IF;
    IF v_status='SUCCEEDED' THEN
        FOR v_output IN SELECT value FROM jsonb_array_elements(p_manifest->'outputs')
        LOOP
            v_path := p_run::text||'/output-'||v_index;
            IF jsonb_typeof(v_output) IS DISTINCT FROM 'object'
               OR coalesce(length(v_output->>'id'),0) NOT BETWEEN 1 AND 80
               OR coalesce(length(btrim(v_output->>'name')),0) NOT BETWEEN 1 AND 150
               OR v_output->>'path' IS DISTINCT FROM v_path
               OR jsonb_typeof(v_output->'row_count') IS DISTINCT FROM 'number'
               OR (v_output->>'row_count') !~ '^(0|[1-9][0-9]{0,17})$'
               OR jsonb_typeof(v_output->'schema') IS DISTINCT FROM 'object'
               OR v_output->'schema'->>'type' IS DISTINCT FROM 'struct'
               OR jsonb_typeof(v_output->'schema'->'fields') IS DISTINCT FROM 'array' THEN
                RAISE EXCEPTION 'PIPELINE_OUTPUT_INVALID';
            END IF;
            INSERT INTO ca_studio.pipeline_output(run_id,output_node_id,output_name,storage_path,row_count,schema_json)
            VALUES(p_run,v_output->>'id',v_output->>'name',v_path,
                   (v_output->>'row_count')::bigint,v_output->'schema');
            v_index:=v_index+1;
        END LOOP;
    END IF;
    RETURN v_status;
END
$complete$;

-- A crashed worker's immutable run is not automatically executed again.
-- Recovery is marked explicitly so the dispatcher can reconcile a committed
-- manifest or fail the run with BATCH_RECOVERY_REQUIRED.
CREATE FUNCTION ca_studio.c1_pipeline_claim_recovery(p_worker uuid,p_lease_seconds integer)
RETURNS TABLE(run_id uuid,lease_generation bigint,requested_by uuid,object_id uuid,pipeline_version integer)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $recovery$
BEGIN
    IF p_worker IS NULL OR p_lease_seconds IS NULL OR p_lease_seconds NOT BETWEEN 5 AND 300 THEN
        RAISE EXCEPTION 'PIPELINE_CLAIM_INVALID';
    END IF;
    RETURN QUERY
    WITH candidate AS (
        SELECT j.run_id FROM ca_studio.job_run j
        WHERE j.object_type='PIPELINE' AND j.run_status='RUNNING'
            AND j.lease_expires_at<=clock_timestamp() AND j.pipeline_version IS NOT NULL
        ORDER BY j.lease_expires_at,j.run_id FOR UPDATE SKIP LOCKED LIMIT 1
    )
    UPDATE ca_studio.job_run j SET worker_id=p_worker,lease_generation=j.lease_generation+1,
        lease_expires_at=clock_timestamp()+make_interval(secs=>p_lease_seconds)
    FROM candidate c WHERE j.run_id=c.run_id
    RETURNING j.run_id,j.lease_generation,j.requested_by,j.object_id,j.pipeline_version;
END
$recovery$;

-- An authorized API must check the actor's object permissions before calling.
-- These functions have no application or worker role grants at this stage.
CREATE FUNCTION ca_studio.c1_pipeline_cancel(p_run uuid)
RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $cancel$
DECLARE v_status text;
BEGIN
    UPDATE ca_studio.job_run SET cancel_requested=true,
        run_status=CASE WHEN run_status='QUEUED' THEN 'CANCELLED' ELSE run_status END,
        finished_at=CASE WHEN run_status='QUEUED' THEN clock_timestamp() ELSE finished_at END
    WHERE run_id=p_run AND object_type='PIPELINE' AND run_status IN ('QUEUED','RUNNING')
    RETURNING run_status INTO v_status;
    IF NOT FOUND THEN RAISE EXCEPTION 'PIPELINE_CANCEL_UNAVAILABLE'; END IF;
    RETURN v_status;
END
$cancel$;

REVOKE ALL ON FUNCTION ca_studio.c1_pipeline_complete(uuid,uuid,bigint,text,jsonb,text) FROM PUBLIC, coreanalytics_app;
REVOKE ALL ON FUNCTION ca_studio.c1_pipeline_claim_recovery(uuid,integer) FROM PUBLIC, coreanalytics_app;
REVOKE ALL ON FUNCTION ca_studio.c1_pipeline_cancel(uuid) FROM PUBLIC, coreanalytics_app;

-- A worker reads only the immutable document for its current live lease.
CREATE FUNCTION ca_studio.c1_pipeline_leased_document(p_run uuid,p_worker uuid,p_generation bigint)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $document$
DECLARE v_document jsonb;
BEGIN
    SELECT d.document->'definition' INTO v_document FROM ca_studio.job_run j
    JOIN ca_studio.object_document d ON (d.object_type,d.object_id,d.version)
        =(j.object_type,j.object_id,j.pipeline_version)
    WHERE j.run_id=p_run AND j.object_type='PIPELINE' AND j.run_status='RUNNING'
        AND j.worker_id=p_worker AND j.lease_generation=p_generation
        AND j.lease_expires_at>clock_timestamp();
    IF v_document IS NULL THEN RAISE EXCEPTION 'PIPELINE_LEASE_LOST'; END IF;
    RETURN v_document;
END
$document$;
REVOKE ALL ON FUNCTION ca_studio.c1_pipeline_leased_document(uuid,uuid,bigint) FROM PUBLIC, coreanalytics_app;
