-- Resolve native STORED charts against an authorized materialized snapshot.
CREATE OR REPLACE FUNCTION ca_studio.c1_native_chart_source_visible(p_actor uuid,p_config jsonb,p_epoch bigint,p_nonce uuid)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $visible$
DECLARE v_key bytea; v_dataset uuid; v_connection uuid; v_sig text; v_result jsonb; v_sharing_allowed boolean;
BEGIN
 IF jsonb_typeof(p_config) IS DISTINCT FROM 'object' OR coalesce(p_config->>'dataset_id','') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN RETURN false; END IF;
 v_dataset:=(p_config->>'dataset_id')::uuid;
 SELECT secret INTO v_key FROM ca_studio_preview.signing_secret WHERE singleton=1;
 IF v_key IS NULL THEN RETURN false; END IF;
 IF p_config->>'dataset_kind'='DIRECT' THEN
    SELECT b.connection_id,EXISTS (SELECT 1 FROM ca_studio.row_access_policy policy
        WHERE policy.dataset_id=d.object_id AND policy.enabled AND policy.policy->>'format'='NATIVE_DIRECT_V1')
    INTO v_connection,v_sharing_allowed
    FROM ca_studio.dataset_source_binding b
    JOIN ca_studio.object_catalog d ON d.object_type='DATASET' AND d.object_id=b.dataset_id AND d.current_version=b.source_document_version
    JOIN ca_studio.connection_metadata m USING (connection_id)
    WHERE b.dataset_id=v_dataset AND d.object_status='NATIVE_DIRECT_DATASET' AND b.access_mode='DIRECT'
      AND ((b.source_kind='RELATION' AND m.connector_type IN ('sqlserver','postgresql'))
        OR (b.source_kind='COLLECTION' AND m.connector_type='typesense'))
      AND NOT EXISTS (SELECT 1 FROM ca_studio.row_access_policy policy
          WHERE policy.dataset_id=d.object_id AND policy.enabled
            AND (m.connector_type='typesense' OR policy.policy->>'format' IS DISTINCT FROM 'NATIVE_DIRECT_V1'));
    IF v_connection IS NULL THEN RETURN false; END IF;
    v_sig:=encode(public.hmac(convert_to(p_actor||'|DATASET|'||v_dataset||'|'||p_epoch||'|'||p_nonce,'UTF8'),v_key,'sha256'),'hex');
    v_result:=ca_studio.c1_native_preview_read(p_actor,'DATASET',v_dataset,p_epoch,p_nonce,v_sig);
    IF v_result#>>'{data,0,effective_role}' IS NULL
        OR (NOT v_sharing_allowed AND v_result#>>'{data,0,effective_role}' NOT IN ('OWNER','ADMIN')) THEN RETURN false; END IF;
    v_sig:=encode(public.hmac(convert_to(p_actor||'|CONNECTION|'||v_connection||'|'||p_epoch||'|'||p_nonce,'UTF8'),v_key,'sha256'),'hex');
    v_result:=ca_studio.c1_native_preview_read(p_actor,'CONNECTION',v_connection,p_epoch,p_nonce,v_sig);
    IF v_result#>>'{data,0,effective_role}' IS NULL
        OR (NOT v_sharing_allowed AND v_result#>>'{data,0,effective_role}' NOT IN ('OWNER','ADMIN')) THEN RETURN false; END IF;
 ELSIF p_config->>'dataset_kind'='STORED' THEN
    RETURN ca_studio.c1_pipeline_input_context(p_actor,v_dataset,true) IS NOT NULL
        AND ca_studio.c1_native_stored_snapshot(v_dataset) IS NOT NULL;
 ELSIF p_config->>'dataset_kind'='PARQUET' THEN
    v_sig:=encode(public.hmac(convert_to('studio-pipeline-output-v1|'||p_actor||'|'||v_dataset||'|'||p_epoch||'|'||p_nonce,'UTF8'),v_key,'sha256'),'hex');
    v_result:=ca_studio.c1_native_pipeline_outputs(p_actor,v_dataset,p_epoch,p_nonce,v_sig);
 ELSE RETURN false; END IF;
 RETURN coalesce((v_result->>'success')='true' AND jsonb_typeof(v_result->'data')='array'
                 AND jsonb_array_length(v_result->'data')=1,false);
EXCEPTION WHEN data_exception THEN RETURN false;
END
$visible$;
