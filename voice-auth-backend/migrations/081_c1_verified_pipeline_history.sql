-- Read terminal BEAM job metadata from the verified checkpoint. It never enters the worker queue.
CREATE TABLE ca_studio.beam_pipeline_job_history (
    run_id uuid PRIMARY KEY,
    object_type varchar(16) NOT NULL DEFAULT 'PIPELINE' CHECK (object_type='PIPELINE'),
    pipeline_id uuid NOT NULL,
    version integer NOT NULL CHECK (version>0),
    status text NOT NULL CHECK (status IN ('SUCCEEDED','FAILED','CANCELLED')),
    created_at timestamptz NOT NULL,
    started_at timestamptz,
    finished_at timestamptz,
    error_code text CHECK (error_code ~ '^[A-Z][A-Z0-9_]{1,63}$'),
    FOREIGN KEY(object_type,pipeline_id) REFERENCES ca_studio.object_catalog(object_type,object_id)
);
CREATE INDEX ix_c1_beam_history_pipeline_date ON ca_studio.beam_pipeline_job_history(pipeline_id,created_at DESC);
REVOKE ALL ON ca_studio.beam_pipeline_job_history FROM PUBLIC,coreanalytics_app;

CREATE OR REPLACE FUNCTION ca_studio.c1_native_pipeline_jobs(
    p_actor uuid,p_run uuid,p_epoch bigint,p_nonce uuid,p_signature text
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER
SET search_path=pg_catalog,pg_temp AS $jobs$
DECLARE
    v_key bytea;
    v_scope jsonb;
    v_rows jsonb;
    v_denied jsonb := '{"success":false,"code":"PIPELINE_JOB_ACCESS_DENIED"}';
BEGIN
    IF current_database()<>'coreanalytics' OR session_user<>'coreanalytics_app'
       OR p_actor IS NULL OR p_epoch IS NULL OR p_nonce IS NULL
       OR abs(extract(epoch FROM clock_timestamp())-p_epoch)>30
       OR p_signature IS NULL OR p_signature !~ '^[a-f0-9]{64}$' THEN RETURN v_denied; END IF;
    SELECT secret INTO v_key FROM ca_studio_preview.signing_secret WHERE singleton=1;
    IF v_key IS NULL OR encode(public.hmac(convert_to('studio-pipeline-jobs-v1|'||p_actor||'|'||
        coalesce(p_run::text,'*')||'|'||p_epoch||'|'||p_nonce,'UTF8'),v_key,'sha256'),'hex')<>p_signature THEN
        RETURN v_denied;
    END IF;
    v_scope:=ca_studio.c1_native_preview_read(p_actor,'PIPELINE',NULL,p_epoch,p_nonce,
        encode(public.hmac(convert_to(p_actor||'|PIPELINE|*|'||p_epoch||'|'||p_nonce,'UTF8'),v_key,'sha256'),'hex'));
    IF (v_scope->>'success') IS DISTINCT FROM 'true' THEN RETURN v_denied; END IF;
    SELECT coalesce(jsonb_agg(row_to_json(visible_jobs) ORDER BY visible_jobs.created_at DESC,visible_jobs.run_id),'[]'::jsonb)
    INTO v_rows FROM (
        SELECT * FROM (
            SELECT j.run_id,j.object_id AS pipeline_id,j.pipeline_version AS version,
                   j.run_status AS status,j.submitted_at AS created_at,j.started_at,j.finished_at,j.error_code,
                   'native'::text AS provider,c.object_name AS pipeline_name
            FROM ca_studio.job_run j
            JOIN ca_studio.object_catalog c ON c.object_type='PIPELINE' AND c.object_id=j.object_id
            JOIN jsonb_array_elements(v_scope->'data') visible ON visible->>'object_id'=j.object_id::text
            WHERE j.object_type='PIPELINE' AND j.pipeline_version IS NOT NULL
                AND (p_run IS NULL OR j.run_id=p_run)
            UNION ALL
            SELECT old.run_id,c.object_id,old.version,old.status,old.created_at,old.started_at,
                   old.finished_at,old.error_code,'snapshot',c.object_name
            FROM ca_studio.beam_verified_object verified
            JOIN ca_studio.object_catalog c ON c.object_type='PIPELINE'
              AND c.object_id=verified.object_id AND c.current_version=verified.catalog_version
            JOIN jsonb_array_elements(v_scope->'data') visible ON visible->>'object_id'=c.object_id::text
            JOIN ca_studio.beam_pipeline_job_history old ON old.pipeline_id=c.object_id
            WHERE verified.object_type='PIPELINE' AND (p_run IS NULL OR old.run_id=p_run)
                AND NOT EXISTS (SELECT 1 FROM ca_studio.job_run j WHERE j.run_id=old.run_id)
        ) merged ORDER BY created_at DESC,run_id LIMIT 100
    ) visible_jobs;
    IF p_run IS NOT NULL AND jsonb_array_length(v_rows)<>1 THEN RETURN v_denied; END IF;
    RETURN jsonb_build_object('success',true,'data',v_rows);
EXCEPTION WHEN data_exception THEN
    RETURN v_denied;
END
$jobs$;
