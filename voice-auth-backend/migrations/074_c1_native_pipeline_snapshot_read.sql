-- Review preserved pipeline definitions during a BEAM outage.
CREATE FUNCTION ca_studio.c1_native_pipeline_snapshot_read(
    p_actor uuid,p_pipeline uuid,p_epoch bigint,p_nonce uuid,p_signature text
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $snapshot$
DECLARE
    allowed jsonb;
    signing_key bytea;
    definition jsonb;
    summary jsonb;
    source_id uuid;
    source_scope jsonb;
    denied CONSTANT jsonb := '{"success":false,"code":"PIPELINE_ACCESS_DENIED"}';
BEGIN
    allowed := ca_studio.c1_native_preview_read(p_actor,'PIPELINE',p_pipeline,p_epoch,p_nonce,p_signature);
    IF allowed->>'success' IS DISTINCT FROM 'true' THEN RETURN denied; END IF;
    IF p_pipeline IS NULL THEN
        RETURN jsonb_build_object('success',true,'data',(
            SELECT coalesce(jsonb_agg(jsonb_build_object('pipeline_id',c.object_id,
                'pipeline_name',c.object_name,'version',c.current_version,'updated_at',c.updated_at)
                ORDER BY c.updated_at DESC,c.object_id),'[]'::jsonb)
            FROM jsonb_array_elements(allowed->'data') AS visible
            JOIN ca_studio.object_catalog c ON c.object_type='PIPELINE'
                AND c.object_id::text=visible->>'object_id'
            JOIN ca_studio.object_document d ON (d.object_type,d.object_id,d.version)=
                (c.object_type,c.object_id,c.current_version)
            WHERE visible->>'effective_role' IN ('OWNER','ADMIN')
                AND c.object_status='SHADOW_CATALOG_ONLY' AND d.document->>'source'='BEAM'
                AND d.document->>'definition_state'='CURRENT_DEFINITION_NOT_HISTORY'
        ));
    END IF;

    IF coalesce(allowed#>>'{data,0,effective_role}','') NOT IN ('OWNER','ADMIN') THEN RETURN denied; END IF;
    SELECT d.document->'definition',
           jsonb_build_object('pipeline_id',c.object_id,'pipeline_name',c.object_name,
               'version',c.current_version,'updated_at',c.updated_at)
    INTO definition, summary
    FROM ca_studio.object_catalog c
    JOIN ca_studio.object_document d ON (d.object_type,d.object_id,d.version)=
        (c.object_type,c.object_id,c.current_version)
    WHERE c.object_type='PIPELINE' AND c.object_id=p_pipeline AND c.object_status='SHADOW_CATALOG_ONLY'
        AND d.document->>'source'='BEAM' AND d.document->>'definition_state'='CURRENT_DEFINITION_NOT_HISTORY';
    IF jsonb_typeof(definition) IS DISTINCT FROM 'object'
       OR jsonb_typeof(definition->'nodes') IS DISTINCT FROM 'array' THEN RETURN denied; END IF;

    SELECT secret INTO signing_key FROM ca_studio_preview.signing_secret WHERE singleton=1;
    FOR source_id IN
        SELECT DISTINCT id::uuid FROM (
            SELECT node#>>'{data,datasetId}' AS id FROM jsonb_array_elements(definition->'nodes') AS node
            UNION ALL
            SELECT source->>'dataset_id' FROM jsonb_array_elements(definition#>'{graph,sources}') AS source
            WHERE source->>'kind'='dataset'
        ) refs WHERE nullif(id,'') IS NOT NULL
    LOOP
        source_scope := ca_studio.c1_native_preview_read(p_actor,'DATASET',source_id,p_epoch,p_nonce,
            encode(public.hmac(convert_to(p_actor||'|DATASET|'||source_id||'|'||p_epoch||'|'||p_nonce,'UTF8'),
                signing_key,'sha256'),'hex'));
        IF source_scope#>>'{data,0,effective_role}' IS NULL THEN RETURN denied; END IF;
    END LOOP;
    RETURN jsonb_build_object('success',true,'data',summary||jsonb_build_object('document',definition));
EXCEPTION WHEN data_exception THEN RETURN denied;
END
$snapshot$;
REVOKE ALL ON FUNCTION ca_studio.c1_native_pipeline_snapshot_read(uuid,uuid,bigint,uuid,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION ca_studio.c1_native_pipeline_snapshot_read(uuid,uuid,bigint,uuid,text) TO coreanalytics_app;
