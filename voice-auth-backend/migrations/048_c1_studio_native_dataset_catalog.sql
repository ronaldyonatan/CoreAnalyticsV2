-- Projects existing native Direct records into the ordinary Datasets catalog.
-- Dataset metadata remains visible after a connection is deactivated.
CREATE FUNCTION ca_studio.c1_native_direct_catalog(
    p_actor uuid, p_epoch bigint, p_nonce uuid, p_signature text
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $catalog$
DECLARE
    v_key bytea;
    v_datasets jsonb;
    v_connections jsonb;
    v_rows jsonb;
    v_denied jsonb := '{"success":false,"code":"NATIVE_DATASET_ACCESS_DENIED"}';
BEGIN
    IF p_actor IS NULL OR p_epoch IS NULL OR p_nonce IS NULL OR p_signature IS NULL THEN
        RETURN v_denied;
    END IF;
    v_datasets := ca_studio.c1_native_preview_read(p_actor,'DATASET',NULL,p_epoch,p_nonce,p_signature);
    IF (v_datasets->>'success') IS DISTINCT FROM 'true' THEN
        RETURN v_denied;
    END IF;
    SELECT secret INTO v_key FROM ca_studio_preview.signing_secret WHERE singleton=1;
    v_connections := ca_studio.c1_native_preview_read(p_actor,'CONNECTION',NULL,p_epoch,p_nonce,
        encode(public.hmac(convert_to(p_actor::text||'|CONNECTION|*|'||p_epoch||'|'||p_nonce,'UTF8'),v_key,'sha256'),'hex'));
    SELECT coalesce(jsonb_agg(jsonb_build_object(
        'dataset_id',c.object_id,'dataset_name',c.object_name,'connection_id',m.connection_id,
        'connection_name',co.object_name,'connector_type',m.connector_type,'source_schema',b.source_schema,
        'source_name',b.source_name,'source_type',b.source_type,'created_at',c.created_at,
        'access_mode','DIRECT','storage_status',CASE WHEN m.is_active THEN 'READY' ELSE 'INACTIVE' END,
        'origin_type','NATIVE_DIRECT','description',d.document->>'description'
    ) ORDER BY c.created_at DESC,c.object_id),'[]') INTO v_rows
    FROM jsonb_array_elements(v_datasets->'data') AS visible
    JOIN ca_studio.object_catalog c ON c.object_type='DATASET' AND c.object_id=(visible->>'object_id')::uuid
    JOIN ca_studio.object_document d ON (d.object_type,d.object_id,d.version)=(c.object_type,c.object_id,c.current_version)
    JOIN ca_studio.dataset_source_binding b ON b.dataset_id=c.object_id AND b.source_document_version=d.version
    JOIN ca_studio.connection_metadata m USING (connection_id)
    JOIN ca_studio.object_catalog co ON co.object_type='CONNECTION' AND co.object_id=m.connection_id
    WHERE c.object_status='NATIVE_DIRECT_DATASET' AND visible->>'effective_role' IN ('OWNER','ADMIN')
    AND EXISTS (SELECT 1 FROM jsonb_array_elements(v_connections->'data') AS connection
                WHERE connection->>'object_id'=m.connection_id::text AND connection->>'effective_role' IN ('OWNER','ADMIN'));
    RETURN jsonb_build_object('success',true,'data',v_rows);
END
$catalog$;

REVOKE ALL ON FUNCTION ca_studio.c1_native_direct_catalog(uuid,bigint,uuid,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION ca_studio.c1_native_direct_catalog(uuid,bigint,uuid,text) TO coreanalytics_app;


CREATE OR REPLACE FUNCTION ca_studio.c1_native_direct_dataset(
    p_actor uuid, p_connection uuid, p_dataset uuid, p_epoch bigint, p_nonce uuid,
    p_payload text, p_signature text
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $dataset$
DECLARE
    v_key bytea;
    v_context text;
    v_runtime_context text;
    v_payload jsonb;
    v_action text;
    v_runtime jsonb;
    v_scope jsonb;
    v_rows jsonb;
    v_name text;
    v_kind text;
    v_version integer;
    v_now timestamptz := clock_timestamp();
    v_denied jsonb := '{"success":false,"code":"NATIVE_DATASET_ACCESS_DENIED"}';
BEGIN
    IF current_database()<>'coreanalytics' OR session_user<>'coreanalytics_app'
       OR p_actor IS NULL OR p_connection IS NULL OR p_epoch IS NULL OR p_nonce IS NULL
       OR abs(extract(epoch FROM v_now)-p_epoch)>30
       OR p_payload IS NULL OR octet_length(p_payload)>16000
       OR p_signature IS NULL OR p_signature !~ '^[0-9a-f]{64}$' THEN
        RETURN v_denied;
    END IF;
    SELECT secret INTO v_key FROM ca_studio_preview.signing_secret WHERE singleton=1;
    v_context := p_actor::text||'|'||p_connection||'|'||coalesce(p_dataset::text,'*')||'|'||p_epoch||'|'||p_nonce;
    IF v_key IS NULL OR encode(public.hmac(convert_to('studio-direct-dataset-v1|'||v_context||'|'||
        p_payload,'UTF8'),v_key,'sha256'),'hex') <> p_signature THEN
        RETURN v_denied;
    END IF;
    v_payload := p_payload::jsonb;
    v_action := v_payload->>'action';
    IF v_action IS NULL OR v_action NOT IN ('LIST','GET','SAVE')
        OR ((v_action='LIST') IS DISTINCT FROM (p_dataset IS NULL)) THEN
        RETURN v_denied;
    END IF;

    IF v_action='SAVE' THEN
        -- Connection mutations take the same owner lock before changing metadata.
        PERFORM 1 FROM ca_studio.object_owner
        WHERE object_type='CONNECTION' AND object_id=p_connection FOR SHARE;
        v_version := (v_payload->>'connection_version')::integer;
    ELSE
        SELECT current_version INTO v_version FROM ca_studio.object_catalog
        WHERE object_type='CONNECTION' AND object_id=p_connection;
    END IF;
    v_runtime_context := p_actor::text||'|CONNECTION|'||p_connection||'|'||p_epoch||'|'||p_nonce;
    v_runtime := ca_studio.c1_native_connection_runtime(p_actor,p_connection,p_epoch,p_nonce,'CHECK_SOURCE',v_version,
        encode(public.hmac(convert_to('studio-runtime-v1|'||v_runtime_context||'|CHECK_SOURCE|'||
            coalesce(v_version::text,'*'),'UTF8'),v_key,'sha256'),'hex'));
    IF (v_runtime->>'success') IS DISTINCT FROM 'true' THEN
        RETURN v_runtime;
    END IF;

    IF v_action IN ('LIST','GET') THEN
        v_context := p_actor::text||'|DATASET|'||coalesce(p_dataset::text,'*')||'|'||p_epoch||'|'||p_nonce;
        v_scope := ca_studio.c1_native_preview_read(p_actor,'DATASET',p_dataset,p_epoch,p_nonce,
            encode(public.hmac(convert_to(v_context,'UTF8'),v_key,'sha256'),'hex'));
        SELECT coalesce(jsonb_agg(jsonb_build_object(
            'dataset_id',c.object_id,'dataset_name',c.object_name,
            'schema',b.source_schema,'name',b.source_name,'type',b.source_type
        ) ORDER BY c.object_name,c.object_id),'[]') INTO v_rows
        FROM jsonb_array_elements(v_scope->'data') AS visible
        JOIN ca_studio.object_catalog c ON c.object_type='DATASET' AND c.object_id=(visible->>'object_id')::uuid
        JOIN ca_studio.dataset_source_binding b ON b.dataset_id=c.object_id
        WHERE c.object_status='NATIVE_DIRECT_DATASET'
          AND b.connection_id=p_connection AND b.source_document_version=c.current_version
          AND visible->>'effective_role' IN ('OWNER','ADMIN')
          AND NOT EXISTS (SELECT 1 FROM ca_studio.row_access_policy policy
              WHERE policy.dataset_id=c.object_id AND policy.enabled);
        IF v_action='GET' AND jsonb_array_length(v_rows)<>1 THEN
            RETURN v_denied;
        END IF;
        RETURN jsonb_build_object('success',true,'data',v_rows);
    END IF;

    v_name := btrim(v_payload->>'dataset_name');
    IF v_name IS NULL OR length(v_name) NOT BETWEEN 1 AND 150
       OR length(v_payload->>'description')>1000
       OR v_payload->>'source_type' IS NULL OR v_payload->>'source_type' NOT IN ('BASE TABLE','VIEW')
       OR coalesce(length(btrim(v_payload->>'source_schema')),0) NOT BETWEEN 1 AND 255
       OR coalesce(length(btrim(v_payload->>'source_name')),0) NOT BETWEEN 1 AND 255 THEN
        RETURN '{"success":false,"code":"DATASET_SOURCE_INVALID"}';
    END IF;
    PERFORM pg_advisory_xact_lock(44111,hashtext(lower(v_name)));
    IF EXISTS (SELECT 1 FROM ca_studio.object_catalog WHERE object_type='DATASET'
       AND object_status='NATIVE_DIRECT_DATASET' AND lower(object_name)=lower(v_name)) THEN
        RETURN '{"success":false,"code":"NATIVE_DATASET_DUPLICATE"}';
    END IF;
    v_now := clock_timestamp();
    IF abs(extract(epoch FROM v_now)-p_epoch)>30 THEN
        RETURN v_denied;
    END IF;
    INSERT INTO ca_studio.access_request_nonce VALUES (p_nonce,to_timestamp(p_epoch+31))
    ON CONFLICT DO NOTHING;
    IF NOT FOUND THEN
        RETURN v_denied;
    END IF;
    DELETE FROM ca_studio.access_request_nonce WHERE nonce IN (
        SELECT nonce FROM ca_studio.access_request_nonce WHERE expires_at<v_now
        ORDER BY expires_at LIMIT 100 FOR UPDATE SKIP LOCKED
    );
    SELECT CASE WHEN connector_type='typesense' THEN 'COLLECTION' ELSE 'RELATION' END INTO v_kind
       FROM ca_studio.connection_metadata WHERE connection_id=p_connection;
    INSERT INTO ca_studio.object_catalog(object_type,object_id,object_name,object_status,created_by)
       VALUES ('DATASET',p_dataset,v_name,'NATIVE_DIRECT_DATASET',p_actor);
    INSERT INTO ca_studio.object_owner(object_type,object_id,owner_user_id) VALUES ('DATASET',p_dataset,p_actor);
    INSERT INTO ca_studio.object_document(object_type,object_id,version,document,created_by)
       VALUES ('DATASET',p_dataset,1,jsonb_build_object('source','POSTGRES_NATIVE',
           'definition_state','NATIVE_DIRECT_SOURCE','source_version',1,'description',coalesce(v_payload->>'description','')),p_actor);
    INSERT INTO ca_studio.dataset_source_binding(dataset_id,source_document_version,connection_id,
       access_mode,source_kind,source_schema,source_name,source_type)
       VALUES (p_dataset,1,p_connection,'DIRECT',v_kind,
       v_payload->>'source_schema',v_payload->>'source_name',v_payload->>'source_type');
    INSERT INTO ca_studio.change_audit(actor_user_id,action,object_type,object_id,result_code)
       VALUES (p_actor,'NATIVE_DIRECT_DATASET_SAVE','DATASET',p_dataset,'OK');
    RETURN jsonb_build_object('success',true,'dataset_id',p_dataset);
END
$dataset$;

REVOKE ALL ON FUNCTION ca_studio.c1_native_direct_dataset(uuid,uuid,uuid,bigint,uuid,text,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION ca_studio.c1_native_direct_dataset(uuid,uuid,uuid,bigint,uuid,text,text) TO coreanalytics_app;
