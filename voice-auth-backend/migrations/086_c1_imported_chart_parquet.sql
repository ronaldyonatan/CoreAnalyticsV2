-- Read a verified chart/output pair without making the artifact a general
-- dataset source or moving a chart to the native write provider.
CREATE FUNCTION ca_studio.c1_imported_chart_parquet(
    p_actor uuid,p_chart uuid,p_epoch bigint,p_nonce uuid,p_signature text
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $preview$
DECLARE
    signing_key bytea;
    scopes jsonb := '{}'::jsonb;
    access_scope jsonb;
    object_kind text;
    rows jsonb;
    denied CONSTANT jsonb := '{"success":false,"code":"CHART_IMPORTED_ACCESS_DENIED"}';
BEGIN
    IF current_database()<>'coreanalytics' OR session_user<>'coreanalytics_app'
       OR p_actor IS NULL OR p_epoch IS NULL OR p_nonce IS NULL
       OR abs(extract(epoch FROM clock_timestamp())-p_epoch)>30
       OR p_signature IS NULL OR p_signature !~ '^[a-f0-9]{64}$' THEN RETURN denied; END IF;
    SELECT secret INTO signing_key FROM ca_studio_preview.signing_secret WHERE singleton=1;
    IF signing_key IS NULL OR encode(public.hmac(convert_to('studio-imported-chart-parquet-v1|'||
       p_actor||'|'||coalesce(p_chart::text,'*')||'|'||p_epoch||'|'||p_nonce,'UTF8'),
       signing_key,'sha256'),'hex')<>p_signature THEN RETURN denied; END IF;

    FOREACH object_kind IN ARRAY ARRAY['CHART','PIPELINE','DATASET','CONNECTION'] LOOP
        access_scope := ca_studio.c1_native_preview_read(p_actor,object_kind,NULL,p_epoch,p_nonce,
            encode(public.hmac(convert_to(p_actor||'|'||object_kind||'|*|'||p_epoch||'|'||p_nonce,'UTF8'),
                signing_key,'sha256'),'hex'));
        IF access_scope->>'success' IS DISTINCT FROM 'true' THEN RETURN denied; END IF;
        scopes := scopes||jsonb_build_object(object_kind,access_scope->'data');
    END LOOP;

    SELECT coalesce(jsonb_agg(
        CASE WHEN p_chart IS NULL THEN jsonb_build_object('chart_id',chart.object_id,'version',chart.current_version)
        ELSE jsonb_build_object('chart_id',chart.object_id,'name',chart.object_name,
            'version',chart.current_version,'config',doc.document->'definition',
            'document_digest',verified.source_payload->>'document_digest',
            'artifact',artifact.reference)
        END ORDER BY chart.object_id),'[]'::jsonb) INTO rows
    FROM ca_studio.object_catalog chart
    JOIN ca_studio.object_document doc ON (doc.object_type,doc.object_id,doc.version)
        =(chart.object_type,chart.object_id,chart.current_version)
    JOIN ca_studio.beam_verified_object verified ON (verified.object_type,verified.object_id,verified.catalog_version)
        =(chart.object_type,chart.object_id,chart.current_version)
    CROSS JOIN LATERAL (SELECT verified.source_payload#>'{parquet,reference}' AS reference) artifact
    JOIN ca_studio.object_catalog pipeline ON pipeline.object_type='PIPELINE'
        AND pipeline.object_id=(artifact.reference->>'pipeline_id')::uuid
    JOIN ca_studio.beam_verified_object pipeline_proof ON
        (pipeline_proof.object_type,pipeline_proof.object_id,pipeline_proof.catalog_version)
        =(pipeline.object_type,pipeline.object_id,pipeline.current_version)
    JOIN ca_studio.beam_pipeline_job_history job ON job.run_id=(artifact.reference->>'run_id')::uuid
        AND job.pipeline_id=pipeline.object_id AND job.version=(artifact.reference->>'version')::integer
        AND job.status='SUCCEEDED'
    WHERE chart.object_type='CHART' AND chart.object_status='SHADOW_CATALOG_ONLY'
        AND (p_chart IS NULL OR p_chart=chart.object_id)
        AND doc.document->>'source'='BEAM' AND doc.document#>>'{definition,dataset_kind}'='PARQUET'
        AND lower(doc.document#>>'{definition,dataset_id}')=artifact.reference->>'output_version_id'
        AND verified.source_payload#>>'{parquet,status}'='PARQUET_MANIFEST_VERIFIED'
        AND verified.source_payload ? 'access' AND pipeline_proof.source_payload ? 'access'
        AND artifact.reference->>'schema_digest' ~ '^[0-9a-f]{64}$'
        AND artifact.reference->>'pipeline_document_digest' ~ '^[0-9a-f]{64}$'
        AND jsonb_typeof(artifact.reference->'schema')='object'
        AND jsonb_typeof(artifact.reference->'source_datasets')='array'
        AND (pipeline_proof.source_payload->>'source_version'=artifact.reference->>'version'
             OR (pipeline_proof.source_payload->'pinned_revisions') ? (artifact.reference->>'version'))
        AND (scopes->'CHART') @> jsonb_build_array(jsonb_build_object('object_id',chart.object_id))
        AND (scopes->'PIPELINE') @> jsonb_build_array(jsonb_build_object('object_id',pipeline.object_id))
        AND NOT EXISTS (
            SELECT 1 FROM jsonb_array_elements_text(artifact.reference->'source_datasets') dependency(id)
            WHERE NOT EXISTS (
                SELECT 1 FROM ca_studio.dataset_source_binding binding
                JOIN ca_studio.object_catalog dataset ON dataset.object_type='DATASET' AND dataset.object_id=binding.dataset_id
                    AND dataset.current_version=binding.source_document_version
                JOIN ca_studio.beam_verified_object source_proof ON
                    (source_proof.object_type,source_proof.object_id,source_proof.catalog_version)
                    =(dataset.object_type,dataset.object_id,dataset.current_version)
                WHERE binding.dataset_id=dependency.id::uuid
                    AND (scopes->'DATASET') @> jsonb_build_array(jsonb_build_object('object_id',binding.dataset_id))
                    AND (scopes->'CONNECTION') @> jsonb_build_array(jsonb_build_object('object_id',binding.connection_id))
                    AND source_proof.source_payload#>'{pdp,active}'='false'::jsonb
                    AND NOT EXISTS (SELECT 1 FROM ca_studio.row_access_policy policy
                        WHERE policy.dataset_id=binding.dataset_id AND policy.enabled)
            )
        );

    IF p_chart IS NOT NULL AND jsonb_array_length(rows)<>1 THEN RETURN denied; END IF;
    RETURN jsonb_build_object('success',true,'data',rows);
EXCEPTION WHEN data_exception THEN RETURN denied;
END
$preview$;

REVOKE ALL ON FUNCTION ca_studio.c1_imported_chart_parquet(uuid,uuid,bigint,uuid,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION ca_studio.c1_imported_chart_parquet(uuid,uuid,bigint,uuid,text) TO coreanalytics_app;
