-- Read output metadata only after checking the current pipeline access and
-- immutable source lineage. Native Direct sources must be visible to the
-- actor and have no enabled row policy. Other source types remain unavailable.
CREATE FUNCTION ca_studio.c1_native_pipeline_outputs(
    p_actor uuid,p_output uuid,p_epoch bigint,p_nonce uuid,p_signature text
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER
SET search_path=pg_catalog,pg_temp AS $outputs$
DECLARE
    v_key bytea;
    v_scope jsonb;
    v_datasets jsonb;
    v_rows jsonb;
    v_denied jsonb := '{"success":false,"code":"PIPELINE_OUTPUT_ACCESS_DENIED"}';
BEGIN
    IF current_database()<>'coreanalytics' OR session_user<>'coreanalytics_app'
       OR p_actor IS NULL OR p_epoch IS NULL OR p_nonce IS NULL
       OR abs(extract(epoch FROM clock_timestamp())-p_epoch)>30
       OR p_signature IS NULL OR p_signature !~ '^[a-f0-9]{64}$' THEN RETURN v_denied; END IF;
    SELECT secret INTO v_key FROM ca_studio_preview.signing_secret WHERE singleton=1;
    IF v_key IS NULL OR encode(public.hmac(convert_to('studio-pipeline-output-v1|'||p_actor||'|'||
        coalesce(p_output::text,'*')||'|'||p_epoch||'|'||p_nonce,'UTF8'),v_key,'sha256'),'hex')<>p_signature THEN
        RETURN v_denied;
    END IF;
    v_scope:=ca_studio.c1_native_preview_read(p_actor,'PIPELINE',NULL,p_epoch,p_nonce,
        encode(public.hmac(convert_to(p_actor||'|PIPELINE|*|'||p_epoch||'|'||p_nonce,'UTF8'),v_key,'sha256'),'hex'));
    IF (v_scope->>'success') IS DISTINCT FROM 'true' THEN RETURN v_denied; END IF;
    v_datasets:=ca_studio.c1_native_preview_read(p_actor,'DATASET',NULL,p_epoch,p_nonce,
        encode(public.hmac(convert_to(p_actor||'|DATASET|*|'||p_epoch||'|'||p_nonce,'UTF8'),v_key,'sha256'),'hex'));
    IF (v_datasets->>'success') IS DISTINCT FROM 'true' THEN RETURN v_denied; END IF;
    SELECT coalesce(jsonb_agg(jsonb_build_object(
        'output_version_id',o.output_version_id,'output_name',o.output_name,
        'output_node_id',o.output_node_id,'row_count',o.row_count,'schema_json',o.schema_json::text,
        'created_at',o.created_at,'run_id',o.run_id,'pipeline_id',j.object_id,
        'pipeline_name',c.object_name,'version',j.pipeline_version
    ) ORDER BY o.created_at DESC,o.output_version_id),'[]') INTO v_rows
    FROM ca_studio.pipeline_output o
    JOIN ca_studio.job_run j ON j.run_id=o.run_id AND j.object_type='PIPELINE' AND j.run_status='SUCCEEDED'
    JOIN ca_studio.object_catalog c ON c.object_type='PIPELINE' AND c.object_id=j.object_id
    JOIN ca_studio.object_document d ON (d.object_type,d.object_id,d.version)
        =(j.object_type,j.object_id,j.pipeline_version)
    JOIN jsonb_array_elements(v_scope->'data') visible ON visible->>'object_id'=j.object_id::text
    WHERE (p_output IS NULL OR o.output_version_id=p_output)
      AND jsonb_typeof(d.document#>'{definition,graph,sources}')='array'
      AND jsonb_array_length(d.document#>'{definition,graph,sources}')>0
      AND NOT EXISTS (
          SELECT 1 FROM jsonb_array_elements(d.document#>'{definition,graph,sources}') source
          WHERE source->>'kind' IS DISTINCT FROM 'fixed'
            AND (
                source->>'kind' IS DISTINCT FROM 'dataset'
                OR NOT EXISTS (
                    SELECT 1 FROM ca_studio.object_catalog dataset
                    JOIN ca_studio.dataset_source_binding binding
                        ON binding.dataset_id=dataset.object_id
                       AND binding.source_document_version=dataset.current_version
                    JOIN jsonb_array_elements(v_datasets->'data') allowed
                        ON allowed->>'object_id'=dataset.object_id::text
                    WHERE dataset.object_type='DATASET' AND dataset.object_status='NATIVE_DIRECT_DATASET'
                      AND dataset.object_id::text=lower(source->>'dataset_id')
                      AND binding.access_mode='DIRECT'
                      AND NOT EXISTS (
                          SELECT 1 FROM ca_studio.row_access_policy policy
                          WHERE policy.dataset_id=dataset.object_id AND policy.enabled
                      )
                )
            )
      );
    IF p_output IS NOT NULL AND jsonb_array_length(v_rows)<>1 THEN RETURN v_denied; END IF;
    RETURN jsonb_build_object('success',true,'data',v_rows);
EXCEPTION WHEN invalid_parameter_value OR data_exception THEN
    RETURN v_denied;
END
$outputs$;
REVOKE ALL ON FUNCTION ca_studio.c1_native_pipeline_outputs(uuid,uuid,bigint,uuid,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION ca_studio.c1_native_pipeline_outputs(uuid,uuid,bigint,uuid,text) TO coreanalytics_app;
