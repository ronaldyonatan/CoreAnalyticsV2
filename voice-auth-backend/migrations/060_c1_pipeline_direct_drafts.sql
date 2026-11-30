-- Permit validated fixed-input graphs in the isolated native Pipeline trial.
-- Direct dataset sources may be saved; external destinations remain disabled.
CREATE OR REPLACE FUNCTION ca_studio.c1_native_pipeline_draft(
    p_actor uuid, p_id uuid, p_epoch bigint, p_nonce uuid,
    p_payload text, p_signature text
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $pipeline$
DECLARE
    v_key bytea;
    v_context text;
    v_payload jsonb;
    v_action text;
    v_acl jsonb;
    v_role text;
    v_version integer;
    v_doc jsonb;
    v_status text;
    v_rows jsonb;
    v_name text;
    v_state text;
    v_now timestamptz := clock_timestamp();
    v_denied jsonb := '{"success":false,"code":"PIPELINE_ACCESS_DENIED"}';
BEGIN
    IF current_database()<>'coreanalytics' OR session_user<>'coreanalytics_app'
       OR p_actor IS NULL OR p_epoch IS NULL OR p_nonce IS NULL
       OR abs(extract(epoch FROM v_now)-p_epoch)>30 OR p_payload IS NULL
       OR octet_length(p_payload)>520000 OR p_signature IS NULL
       OR p_signature !~ '^[a-f0-9]{64}$' THEN RETURN v_denied; END IF;
    SELECT secret INTO v_key FROM ca_studio_preview.signing_secret WHERE singleton=1;
    v_context := p_actor::text||'|PIPELINE|'||coalesce(p_id::text,'*')||'|'||p_epoch||'|'||p_nonce;
    IF v_key IS NULL OR encode(public.hmac(convert_to('studio-pipeline-draft-v1|'||v_context||'|'||p_payload,'UTF8'),v_key,'sha256'),'hex') <> p_signature THEN RETURN v_denied; END IF;
    v_payload := p_payload::jsonb;
    v_action := v_payload->>'action';
    IF v_action='LIST' AND p_id IS NULL THEN
        v_acl := ca_studio.c1_native_preview_read(p_actor,'PIPELINE',NULL,p_epoch,p_nonce,
            encode(public.hmac(convert_to(v_context,'UTF8'),v_key,'sha256'),'hex'));
        IF (v_acl->>'success') IS DISTINCT FROM 'true' THEN RETURN v_denied; END IF;
        SELECT coalesce(jsonb_agg(jsonb_build_object('pipeline_id',c.object_id,'pipeline_name',c.object_name,
            'version',c.current_version,'updated_at',c.updated_at) ORDER BY c.updated_at DESC),'[]')
        INTO v_rows FROM jsonb_array_elements(v_acl->'data') visible
        JOIN ca_studio.object_catalog c ON c.object_type='PIPELINE' AND c.object_id=(visible->>'object_id')::uuid
        WHERE c.object_status='NATIVE_DRAFT';
        RETURN jsonb_build_object('success',true,'data',v_rows);
    ELSIF v_action='CREATE' THEN
        IF p_id IS NULL THEN RETURN v_denied; END IF;
        v_acl := ca_studio.c1_native_preview_read(p_actor,'PIPELINE',NULL,p_epoch,p_nonce,
            encode(public.hmac(convert_to(p_actor::text||'|PIPELINE|*|'||p_epoch||'|'||p_nonce,'UTF8'),v_key,'sha256'),'hex'));
        IF (v_acl->>'success') IS DISTINCT FROM 'true' THEN RETURN v_denied; END IF;
    ELSIF v_action IN ('GET','UPDATE') AND p_id IS NOT NULL THEN
        IF v_action='UPDATE' THEN
            PERFORM 1 FROM ca_studio.object_owner WHERE object_type='PIPELINE' AND object_id=p_id FOR UPDATE;
        END IF;
        v_acl := ca_studio.c1_native_preview_read(p_actor,'PIPELINE',p_id,p_epoch,p_nonce,
            encode(public.hmac(convert_to(v_context,'UTF8'),v_key,'sha256'),'hex'));
        v_role := v_acl#>>'{data,0,effective_role}';
        IF v_role IS NULL OR (v_action='UPDATE' AND v_role NOT IN ('OWNER','ADMIN','EDITOR')) THEN RETURN v_denied; END IF;
        SELECT current_version,object_status INTO v_version,v_status FROM ca_studio.object_catalog WHERE object_type='PIPELINE' AND object_id=p_id;
        IF v_status IS DISTINCT FROM 'NATIVE_DRAFT' THEN RETURN v_denied; END IF;
        IF v_action='GET' THEN
            SELECT document->'definition' INTO v_doc FROM ca_studio.object_document
            WHERE object_type='PIPELINE' AND object_id=p_id AND version=v_version;
            IF v_doc IS NULL THEN RETURN '{"success":false,"code":"PIPELINE_DEFINITION_UNAVAILABLE"}'; END IF;
            RETURN jsonb_build_object('success',true,'pipeline_id',p_id,'pipeline_name',(SELECT object_name FROM ca_studio.object_catalog WHERE object_type='PIPELINE' AND object_id=p_id),'version',v_version,'document',v_doc);
        END IF;
        IF v_version IS DISTINCT FROM (v_payload->>'expected_version')::integer THEN
            RETURN '{"success":false,"code":"PIPELINE_VERSION_CONFLICT"}';
        END IF;
    ELSE RETURN v_denied;
    END IF;
    v_name := btrim(v_payload->>'name');
    v_doc := v_payload->'document';
    IF coalesce(length(v_name),0) NOT BETWEEN 1 AND 150 OR jsonb_typeof(v_doc) IS DISTINCT FROM 'object'
       OR jsonb_typeof(v_doc->'nodes') IS DISTINCT FROM 'array'
       OR jsonb_typeof(v_doc->'edges') IS DISTINCT FROM 'array'
       OR NOT (v_doc ? 'graph') THEN
       RETURN '{"success":false,"code":"PIPELINE_INPUT_INVALID"}';
    END IF;
    v_state:='NATIVE_DRAFT';
    IF v_doc->'graph'<>'null'::jsonb THEN
        IF jsonb_typeof(v_doc->'graph') IS DISTINCT FROM 'object'
           OR jsonb_typeof(v_doc#>'{graph,sources}') IS DISTINCT FROM 'array'
           OR jsonb_typeof(v_doc#>'{graph,outputs}') IS DISTINCT FROM 'array'
           OR jsonb_array_length(v_doc#>'{graph,sources}')=0
           OR EXISTS (SELECT 1 FROM jsonb_array_elements(v_doc#>'{graph,sources}') source
                      WHERE source->>'kind' NOT IN ('fixed','dataset') OR source->>'kind' IS NULL OR (source->>'kind'='dataset' AND coalesce(source->>'dataset_id','') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'))
           OR EXISTS (SELECT 1 FROM jsonb_array_elements(v_doc#>'{graph,outputs}') output
                      WHERE output ? 'destination') THEN
            RETURN '{"success":false,"code":"PIPELINE_NATIVE_SOURCE_UNAVAILABLE"}';
        END IF;
        v_state:='NATIVE_EXECUTABLE';
    END IF;
    v_now := clock_timestamp();
    IF abs(extract(epoch FROM v_now)-p_epoch)>30 THEN RETURN v_denied; END IF;
    INSERT INTO ca_studio.access_request_nonce VALUES(p_nonce,to_timestamp(p_epoch+31)) ON CONFLICT DO NOTHING;
    IF NOT FOUND THEN RETURN v_denied; END IF;
    DELETE FROM ca_studio.access_request_nonce WHERE nonce IN (
        SELECT nonce FROM ca_studio.access_request_nonce WHERE expires_at<v_now
        ORDER BY expires_at LIMIT 100 FOR UPDATE SKIP LOCKED
    );
    IF v_action='CREATE' THEN
        v_version:=1;
        INSERT INTO ca_studio.object_catalog(object_type,object_id,object_name,object_status,created_by)
        VALUES('PIPELINE',p_id,v_name,'NATIVE_DRAFT',p_actor);
        INSERT INTO ca_studio.object_owner(object_type,object_id,owner_user_id) VALUES('PIPELINE',p_id,p_actor);
    ELSE
        v_version:=v_version+1;
        UPDATE ca_studio.object_catalog SET object_name=v_name,current_version=v_version,updated_at=now()
        WHERE object_type='PIPELINE' AND object_id=p_id;
    END IF;
    INSERT INTO ca_studio.object_document(object_type,object_id,version,document,created_by)
    VALUES('PIPELINE',p_id,v_version,jsonb_build_object('source','POSTGRES_NATIVE',
        'definition_state',v_state,'source_version',v_version,'definition',v_doc),p_actor);
    INSERT INTO ca_studio.change_audit(actor_user_id,action,object_type,object_id,result_code)
    VALUES(p_actor,'PIPELINE_DRAFT_SAVE','PIPELINE',p_id,'OK');
    RETURN jsonb_build_object('success',true,'pipeline_id',p_id,'pipeline_name',v_name,'version',v_version);
END
$pipeline$;
REVOKE ALL ON FUNCTION ca_studio.c1_native_pipeline_draft(uuid,uuid,bigint,uuid,text,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION ca_studio.c1_native_pipeline_draft(uuid,uuid,bigint,uuid,text,text) TO coreanalytics_app;
