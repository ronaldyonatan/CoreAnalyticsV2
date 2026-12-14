BEGIN;
CREATE INDEX IF NOT EXISTS data_forensics_terminal_event_day_idx
    ON ca_studio.historical_validation_event(dataset_id, created_at)
    WHERE action IN ('PENDING','AUTO_APPROVED','ERROR');

CREATE OR REPLACE FUNCTION ca_studio.data_forensics_overview(
    p_actor uuid, p_epoch bigint, p_nonce uuid, p_signature text
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $overview$
DECLARE
    secret bytea;
    datasets jsonb;
    dataset_count bigint;
    outputs jsonb;
    day_start timestamptz := date_trunc('day', statement_timestamp(), 'Asia/Jakarta');
    denied CONSTANT jsonb := '{"success":false,"code":"VALIDATION_ACCESS_DENIED"}';
BEGIN
    IF current_database() <> 'coreanalytics' OR session_user <> 'coreanalytics_app'
       OR p_actor IS NULL OR p_epoch IS NULL OR p_nonce IS NULL OR p_signature IS NULL
       OR abs(extract(epoch FROM clock_timestamp())-p_epoch)>30 THEN RETURN denied; END IF;
    SELECT s.secret INTO secret FROM ca_studio_preview.signing_secret s WHERE singleton=1;
    IF secret IS NULL OR p_signature IS DISTINCT FROM encode(public.hmac(
        convert_to('data-forensics-overview-v1|'||p_actor||'|'||p_epoch||'|'||p_nonce,'UTF8'),secret,'sha256'),'hex')
    THEN RETURN denied; END IF;

    WITH catalog AS MATERIALIZED (
        SELECT c.object_id AS id, c.object_name AS name,
            ca_studio.c1_native_preview_read(p_actor,'DATASET',c.object_id,p_epoch,p_nonce,
                encode(public.hmac(convert_to(p_actor||'|DATASET|'||c.object_id||'|'||p_epoch||'|'||p_nonce,'UTF8'),
                    secret,'sha256'),'hex'))#>>'{data,0,effective_role}' AS role
        FROM ca_studio.object_catalog c
        WHERE c.object_type='DATASET' AND c.object_status='NATIVE_STORED_DATASET'
          AND NOT EXISTS(SELECT 1 FROM ca_studio.native_dataset_archive a WHERE a.dataset_id=c.object_id)
    ), visible AS MATERIALIZED (
        SELECT c.id,c.name,c.role,p.dataset_id AS protected_id,
            coalesce(p.state,'setup_'||s.status,'unconfigured') AS state,
            coalesce(p.reviewer_user_id=p_actor,false) AS can_decide
        FROM catalog c
        LEFT JOIN ca_studio.historical_validation_policy p ON p.dataset_id=c.id
        LEFT JOIN ca_studio.historical_validation_setup s ON s.dataset_id=c.id AND p.dataset_id IS NULL
        WHERE c.role IS NOT NULL AND (
            (p.dataset_id IS NULL AND s.dataset_id IS NULL)
            OR (p.dataset_id IS NOT NULL AND (c.role IN ('OWNER','ADMIN') OR p.reviewer_user_id=p_actor))
            OR (s.dataset_id IS NOT NULL AND (c.role='OWNER' OR s.reviewer_user_id=p_actor))
        )
    )
    SELECT coalesce(jsonb_agg(jsonb_build_object(
        'id',v.id,'name',v.name,'can_configure',v.role='OWNER','can_decide',v.can_decide,'state',v.state,
        'checked_today',coalesce(e.checked,false),'failed_today',coalesce(e.failed,false),
        'latest_check',e.latest_check,'changes',coalesce(pending.counts,'{}'::jsonb)
    ) ORDER BY v.name,v.id),'[]'), (SELECT count(*) FROM catalog WHERE role IS NOT NULL) INTO datasets,dataset_count
    FROM visible v
    LEFT JOIN LATERAL (
        SELECT bool_or(action IN ('PENDING','AUTO_APPROVED')) AS checked,
            bool_or(action='ERROR') AS failed,
            max(created_at) FILTER (WHERE action IN ('PENDING','AUTO_APPROVED','ERROR')) AS latest_check
        FROM ca_studio.historical_validation_event
        WHERE dataset_id=v.protected_id AND created_at>=day_start
          AND action IN ('PENDING','AUTO_APPROVED','ERROR')
    ) e ON true
    LEFT JOIN LATERAL (
        SELECT counts FROM ca_studio.historical_validation_event
        WHERE dataset_id=v.protected_id AND v.state='pending' AND action='PENDING'
        ORDER BY event_id DESC LIMIT 1
    ) pending ON true;

    -- Use the existing Parquet catalog's lineage, storage and access checks.
    outputs := ca_studio.c1_native_pipeline_outputs(p_actor,NULL,p_epoch,p_nonce,
        encode(public.hmac(convert_to('studio-pipeline-output-v1|'||p_actor||'|*|'||p_epoch||'|'||p_nonce,'UTF8'),
            secret,'sha256'),'hex'));
    RETURN jsonb_build_object('success',true,'data',jsonb_build_object(
        'day',to_char(day_start AT TIME ZONE 'Asia/Jakarta','YYYY-MM-DD'),
        'datasets',datasets,'dataset_count',dataset_count,
        'etl_outputs',CASE WHEN outputs->>'success'='true' THEN (
            SELECT coalesce(jsonb_agg(jsonb_build_object('id',o->>'output_version_id','name',o->>'output_name',
                'pipeline',o->>'pipeline_name','created_at',o->>'created_at') ORDER BY o->>'created_at' DESC),'[]')
            FROM jsonb_array_elements(outputs->'data') o
        ) END));
END
$overview$;
REVOKE ALL ON FUNCTION ca_studio.data_forensics_overview(uuid,bigint,uuid,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION ca_studio.data_forensics_overview(uuid,bigint,uuid,text) TO coreanalytics_app;
COMMIT;
