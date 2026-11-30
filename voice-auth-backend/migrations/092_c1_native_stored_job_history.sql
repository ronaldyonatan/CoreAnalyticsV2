-- List and inspect STORED refreshes through current dataset permissions.
CREATE FUNCTION ca_studio.c1_native_stored_jobs(
    p_actor uuid, p_run uuid, p_epoch bigint, p_nonce uuid, p_signature text
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $history$
DECLARE
    signing_key bytea;
    access_result jsonb;
    rows jsonb;
    denied CONSTANT jsonb := '{"success":false,"code":"STORED_JOB_ACCESS_DENIED"}';
BEGIN
    IF current_database()<>'coreanalytics' OR session_user<>'coreanalytics_app'
       OR p_actor IS NULL OR p_epoch IS NULL OR p_nonce IS NULL
       OR abs(extract(epoch FROM clock_timestamp())-p_epoch)>30
       OR p_signature IS NULL OR p_signature !~ '^[a-f0-9]{64}$'
    THEN RETURN denied; END IF;

    SELECT secret INTO signing_key FROM ca_studio_preview.signing_secret WHERE singleton=1;
    IF signing_key IS NULL OR encode(public.hmac(convert_to(
        'studio-stored-jobs-v1|'||p_actor||'|'||coalesce(p_run::text,'*')||'|'||p_epoch||'|'||p_nonce,
        'UTF8'),signing_key,'sha256'),'hex')<>p_signature
    THEN RETURN denied; END IF;

    access_result := ca_studio.c1_native_preview_read(p_actor,'DATASET',NULL,p_epoch,p_nonce,
        encode(public.hmac(convert_to(p_actor||'|DATASET|*|'||p_epoch||'|'||p_nonce,
            'UTF8'),signing_key,'sha256'),'hex'));
    IF access_result->>'success' IS DISTINCT FROM 'true' THEN RETURN denied; END IF;

    SELECT coalesce(jsonb_agg(to_jsonb(item) ORDER BY item.created_at DESC,item.run_id),'[]'::jsonb)
    INTO rows
    FROM (
        SELECT job.run_id, job.object_id AS dataset_id, job.run_status AS status,
               job.submitted_at AS created_at, job.started_at, job.finished_at, job.error_code,
               CASE WHEN EXISTS (SELECT 1 FROM ca_studio.schedule_dispatch d WHERE d.run_id=job.run_id)
                    THEN 'SCHEDULED' ELSE 'MANUAL' END AS trigger_type
        FROM ca_studio.job_run job
        JOIN ca_studio.object_catalog dataset
          ON (dataset.object_type,dataset.object_id)=(job.object_type,job.object_id)
        JOIN jsonb_array_elements(access_result->'data') visible
          ON visible->>'object_id'=dataset.object_id::text
        WHERE job.object_type='DATASET' AND dataset.object_status='NATIVE_STORED_DATASET'
          AND job.pipeline_version IS NOT NULL AND (p_run IS NULL OR job.run_id=p_run)
        ORDER BY job.submitted_at DESC, job.run_id
        LIMIT 200
    ) item;
    IF p_run IS NOT NULL AND jsonb_array_length(rows)<>1 THEN RETURN denied; END IF;
    RETURN jsonb_build_object('success',true,'data',rows);
END
$history$;
REVOKE ALL ON FUNCTION ca_studio.c1_native_stored_jobs(uuid,uuid,bigint,uuid,text)
    FROM PUBLIC,coreanalytics_pipeline_worker;
GRANT EXECUTE ON FUNCTION ca_studio.c1_native_stored_jobs(uuid,uuid,bigint,uuid,text) TO coreanalytics_app;
