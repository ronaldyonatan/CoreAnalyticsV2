-- Restricted runtime gateway. Only signed, owner/admin-authorized requests
-- can retrieve an encrypted envelope for a specific connection.
CREATE FUNCTION ca_studio.c1_native_connection_runtime(
    p_actor uuid, p_id uuid, p_epoch bigint, p_nonce uuid,
    p_operation text, p_version integer, p_signature text
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $runtime$
DECLARE
    v_key bytea;
    v_context text;
    v_acl jsonb;
    v_record record;
    v_meta ca_studio.connection_metadata%ROWTYPE;
    v_version integer;
    v_secure ca_studio.connection_vault%ROWTYPE;
    v_denied jsonb := '{"success":false,"code":"NATIVE_CONNECTION_ACCESS_DENIED"}';
    v_now timestamptz := clock_timestamp();
BEGIN
    IF current_database()<>'coreanalytics' OR session_user<>'coreanalytics_app'
       OR p_actor IS NULL OR p_id IS NULL OR p_epoch IS NULL OR p_nonce IS NULL
       OR abs(extract(epoch FROM v_now) - p_epoch)>30
       OR p_operation IS NULL OR p_operation NOT IN ('ACTIVATION_TARGET','SOURCE_TARGET','CHECK_SOURCE','ACTIVATE','DEACTIVATE')
       OR p_signature IS NULL OR p_signature !~ '^[0-9a-f]{64}$' THEN
        RETURN v_denied;
    END IF;
    SELECT secret INTO v_key FROM ca_studio_preview.signing_secret WHERE singleton=1;
    v_context := p_actor::text||'|CONNECTION|'||p_id||'|'||p_epoch||'|'||p_nonce;
    IF v_key IS NULL OR encode(public.hmac(convert_to('studio-runtime-v1|'||v_context||'|'||
       p_operation||'|'||coalesce(p_version::text,'*'),'UTF8'),v_key,'sha256'),'hex') <> p_signature THEN
        RETURN v_denied;
    END IF;

    IF p_operation IN ('ACTIVATE','DEACTIVATE') THEN
        PERFORM 1 FROM ca_studio.object_owner
        WHERE object_type='CONNECTION' AND object_id=p_id FOR UPDATE;
        PERFORM 1 FROM ca_studio.connection_metadata WHERE connection_id=p_id FOR UPDATE;
    END IF;
    v_acl := ca_studio.c1_native_preview_read(p_actor,'CONNECTION',p_id,p_epoch,p_nonce,
        encode(public.hmac(convert_to(v_context,'UTF8'),v_key,'sha256'),'hex'));
    IF coalesce(v_acl#>>'{data,0,effective_role}','') NOT IN ('OWNER','ADMIN') THEN
        RETURN v_denied;
    END IF;
    SELECT m AS metadata,c.current_version,v AS secure INTO v_record
    FROM ca_studio.connection_metadata m
    JOIN ca_studio.object_catalog c ON c.object_type='CONNECTION' AND c.object_id=m.connection_id
    LEFT JOIN ca_studio.connection_vault v ON v.connection_id=m.connection_id AND v.key_version=2
    WHERE m.connection_id=p_id;
    IF NOT FOUND THEN
        RETURN v_denied;
    END IF;
    v_meta := v_record.metadata;
    v_version := v_record.current_version;
    v_secure := v_record.secure;

    IF p_operation IN ('ACTIVATE','CHECK_SOURCE') AND v_version IS DISTINCT FROM p_version THEN
        RETURN '{"success":false,"code":"NATIVE_CONNECTION_CHANGED"}';
    END IF;
    IF p_operation IN ('SOURCE_TARGET','CHECK_SOURCE') AND
       (NOT v_meta.is_active OR v_meta.credential_state<>'READY') THEN
        RETURN '{"success":false,"code":"NATIVE_CONNECTION_INACTIVE"}';
    END IF;
    IF p_operation <> 'DEACTIVATE' AND (v_secure.connection_id IS NULL OR v_meta.credential_state='REKEY_REQUIRED') THEN
        RETURN '{"success":false,"code":"NATIVE_CONNECTION_REKEY_REQUIRED"}';
    END IF;
    IF p_operation='CHECK_SOURCE' THEN
        RETURN '{"success":true}';
    END IF;
    IF p_operation IN ('ACTIVATION_TARGET','SOURCE_TARGET') THEN
        RETURN jsonb_build_object('success',true,'version',v_version,
            'target',jsonb_build_object(
                'connector_type',v_meta.connector_type,'server_host',v_meta.server_host,
                'server_port',v_meta.server_port,'database_name',v_meta.database_name,
                'login_username',v_meta.login_username,'encrypt_transport',v_meta.encrypt_transport,
                'trust_server_certificate',v_meta.trust_server_certificate,
                'connection_timeout_seconds',v_meta.connection_timeout_seconds
            ),'nonce_hex',encode(v_secure.nonce,'hex'),'ciphertext_hex',encode(v_secure.ciphertext,'hex'));
    END IF;

    v_now := clock_timestamp();
    IF abs(extract(epoch FROM v_now) - p_epoch)>30 THEN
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
    IF v_meta.is_active IS DISTINCT FROM (p_operation='ACTIVATE') THEN
        UPDATE ca_studio.connection_metadata SET is_active=(p_operation='ACTIVATE'),
            credential_state=CASE WHEN p_operation='ACTIVATE' THEN 'READY' ELSE credential_state END
        WHERE connection_id=p_id;
        UPDATE ca_studio.object_catalog SET current_version=current_version+1,updated_at=now()
        WHERE object_type='CONNECTION' AND object_id=p_id;
        INSERT INTO ca_studio.change_audit(actor_user_id,action,object_type,object_id,result_code)
        VALUES (p_actor,CASE WHEN p_operation='ACTIVATE' THEN 'NATIVE_CONNECTION_ACTIVATE'
                            ELSE 'NATIVE_CONNECTION_DEACTIVATE' END,'CONNECTION',p_id,'OK');
    END IF;
    RETURN jsonb_build_object('success',true,'is_active',p_operation='ACTIVATE');
END
$runtime$;

REVOKE ALL ON FUNCTION ca_studio.c1_native_connection_runtime(uuid,uuid,bigint,uuid,text,integer,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION ca_studio.c1_native_connection_runtime(uuid,uuid,bigint,uuid,text,integer,text) TO coreanalytics_app;
