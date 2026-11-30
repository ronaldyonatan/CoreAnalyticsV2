-- Show catalog metadata from the verified import when BEAM is unavailable.
CREATE FUNCTION ca_studio.c1_native_dataset_snapshot_read(
    p_actor uuid,p_epoch bigint,p_nonce uuid,p_signature text
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $snapshot$
DECLARE
    dataset_scope jsonb;
    connection_scope jsonb;
    signing_key bytea;
    denied CONSTANT jsonb := '{"success":false,"code":"NATIVE_DATASET_ACCESS_DENIED"}';
BEGIN
    dataset_scope := ca_studio.c1_native_preview_read(p_actor,'DATASET',NULL,p_epoch,p_nonce,p_signature);
    IF dataset_scope->>'success' IS DISTINCT FROM 'true' THEN RETURN denied; END IF;
    SELECT secret INTO signing_key FROM ca_studio_preview.signing_secret WHERE singleton=1;
    connection_scope := ca_studio.c1_native_preview_read(p_actor,'CONNECTION',NULL,p_epoch,p_nonce,
        encode(public.hmac(convert_to(p_actor||'|CONNECTION|*|'||p_epoch||'|'||p_nonce,'UTF8'),
            signing_key,'sha256'),'hex'));
    IF connection_scope->>'success' IS DISTINCT FROM 'true' THEN RETURN denied; END IF;
    RETURN jsonb_build_object('success',true,'data',(
        SELECT coalesce(jsonb_agg(jsonb_build_object(
            'dataset_id',c.object_id,'dataset_name',c.object_name,'connection_id',m.connection_id,
            'connection_name',co.object_name,'connector_type',m.connector_type,
            'source_schema',CASE WHEN b.source_kind='QUERY' THEN '__coreanalytics_query__' ELSE b.source_schema END,
            'source_name',coalesce(b.source_name,'SQL Query'),'access_mode',b.access_mode,
            'origin_type','BEAM_DATASET_SNAPSHOT','storage_status','SNAPSHOT'
        ) ORDER BY c.object_name,c.object_id),'[]'::jsonb)
        FROM jsonb_array_elements(dataset_scope->'data') AS visible
        JOIN ca_studio.object_catalog c ON c.object_type='DATASET' AND c.object_id=(visible->>'object_id')::uuid
        JOIN ca_studio.object_document d ON (d.object_type,d.object_id,d.version)=(c.object_type,c.object_id,c.current_version)
        JOIN ca_studio.dataset_source_binding b ON b.dataset_id=c.object_id AND b.source_document_version=d.version
        JOIN ca_studio.connection_metadata m USING (connection_id)
        JOIN ca_studio.object_catalog co ON co.object_type='CONNECTION' AND co.object_id=m.connection_id
        WHERE c.object_status='SHADOW_CATALOG_ONLY' AND d.document->>'source'='BEAM'
            AND d.document->>'definition_state'='CATALOG_SNAPSHOT_NOT_FULL_DEFINITION'
            AND visible->>'effective_role' IN ('OWNER','ADMIN')
            AND EXISTS (SELECT 1 FROM jsonb_array_elements(connection_scope->'data') AS connection
                WHERE connection->>'object_id'=m.connection_id::text AND connection->>'effective_role' IN ('OWNER','ADMIN'))
    ));
END
$snapshot$;
REVOKE ALL ON FUNCTION ca_studio.c1_native_dataset_snapshot_read(uuid,bigint,uuid,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION ca_studio.c1_native_dataset_snapshot_read(uuid,bigint,uuid,text) TO coreanalytics_app;
