-- The application can submit encrypted credentials via this gateway. It
-- cannot read either ciphertext or plaintext from the vault.
CREATE FUNCTION ca_studio.c1_native_connections(
    p_actor uuid, p_id uuid, p_epoch bigint, p_nonce uuid,
    p_payload text, p_signature text
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $connections$
DECLARE
    v_key bytea;
    v_context text;
    v_data jsonb;
    v_acl jsonb;
    v_rows jsonb;
    v_action text;
    v_name text;
    v_connector text;
    v_version integer;
    v_active boolean;
    v_now timestamptz := clock_timestamp();
    v_denied jsonb := '{"success":false,"code":"NATIVE_CONNECTION_ACCESS_DENIED"}';
BEGIN
    IF current_database()<>'coreanalytics' OR session_user<>'coreanalytics_app'
        OR p_actor IS NULL OR p_epoch IS NULL OR p_nonce IS NULL
        OR abs(extract(epoch FROM v_now) - p_epoch)>30
        OR p_payload IS NULL OR octet_length(p_payload)>20000
        OR p_signature IS NULL OR p_signature !~ '^[a-f0-9]{64}$' THEN
        RETURN v_denied;
    END IF;
    SELECT secret INTO v_key FROM ca_studio_preview.signing_secret WHERE singleton=1;
    v_context := p_actor::text||'|CONNECTION|'||coalesce(p_id::text,'*')||'|'||p_epoch||'|'||p_nonce;
    IF v_key IS NULL OR encode(public.hmac(
        convert_to('studio-connections-v1|'||v_context||'|'||p_payload,'UTF8'),v_key,'sha256'),'hex') <> p_signature THEN
        RETURN v_denied;
    END IF;

    v_data := p_payload::jsonb;
    v_action := v_data->>'action';
    IF (v_action IN ('EDIT','CHECK')) IS TRUE AND p_id IS NOT NULL THEN
        -- Serialize writes with ownership and sharing changes.
        IF v_action='EDIT' THEN
            PERFORM 1 FROM ca_studio.object_owner WHERE object_type='CONNECTION' AND object_id=p_id FOR UPDATE;
        END IF;
        v_acl := ca_studio.c1_native_preview_read(p_actor,'CONNECTION',p_id,p_epoch,p_nonce,
            encode(public.hmac(convert_to(v_context,'UTF8'),v_key,'sha256'),'hex'));
        IF coalesce(v_acl#>>'{data,0,effective_role}','') NOT IN ('ADMIN','OWNER') THEN
            RETURN v_denied;
        END IF;
    ELSIF (v_action='LIST' AND p_id IS NULL) OR (v_action='CREATE' AND p_id IS NOT NULL) THEN
        v_acl := ca_studio.c1_native_preview_read(p_actor,'CONNECTION',NULL,p_epoch,p_nonce,
            encode(public.hmac(convert_to(
                p_actor::text||'|CONNECTION|*|'||p_epoch||'|'||p_nonce,'UTF8'),v_key,'sha256'),'hex'));
        IF (v_acl->>'success') IS DISTINCT FROM 'true' THEN
            RETURN v_denied;
        END IF;
    ELSE
        RETURN v_denied;
    END IF;

    IF v_action='LIST' THEN
        SELECT coalesce(jsonb_agg(jsonb_build_object(
            'connection_id',m.connection_id,'connection_name',c.object_name,
            'connection_type',m.connector_type,'server_host',m.server_host,'server_port',m.server_port,
            'database_name',m.database_name,'login_username',m.login_username,'is_active',m.is_active,
            'encrypt_transport',m.encrypt_transport,'trust_server_certificate',m.trust_server_certificate,
            'connection_timeout_seconds',m.connection_timeout_seconds,'credential_state',m.credential_state,
            'effective_role',visible->>'effective_role','created_at',c.created_at) ORDER BY c.object_name,c.object_id),'[]')
        INTO v_rows
        FROM jsonb_array_elements(v_acl->'data') AS visible
        JOIN ca_studio.connection_metadata m ON m.connection_id=(visible->>'object_id')::uuid
        JOIN ca_studio.object_catalog c ON c.object_type='CONNECTION' AND c.object_id=m.connection_id;
        RETURN jsonb_build_object('success',true,'data',v_rows);
    END IF;

    IF v_action IN ('CHECK','EDIT') THEN
        SELECT c.current_version,m.connector_type,m.is_active INTO v_version,v_connector,v_active
        FROM ca_studio.connection_metadata m
        JOIN ca_studio.object_catalog c ON c.object_type='CONNECTION' AND c.object_id=m.connection_id
        WHERE m.connection_id=p_id;
        IF NOT FOUND THEN
            RETURN v_denied;
        END IF;
        IF v_active THEN
            RETURN '{"success":false,"code":"NATIVE_CONNECTION_ACTIVE_EDIT_DISABLED"}';
        END IF;
        IF v_action='CHECK' THEN
            RETURN jsonb_build_object('success',true,'version',v_version,'connector_type',v_connector);
        END IF;
        IF v_version IS DISTINCT FROM (v_data->>'version')::integer THEN
            RETURN '{"success":false,"code":"NATIVE_CONNECTION_CHANGED"}';
        END IF;
        IF v_connector IS DISTINCT FROM (v_data->>'connector_type') THEN
            RETURN '{"success":false,"code":"CONNECTOR_TYPE_IMMUTABLE"}';
        END IF;
    END IF;

    v_name := btrim(v_data->>'connection_name');
    IF v_name IS NULL OR length(v_name) NOT BETWEEN 1 AND 150
        OR (v_data->>'connector_type') IS NULL
        OR (v_data->>'connector_type') NOT IN ('postgresql','sqlserver','typesense')
        OR v_data->>'nonce_hex' IS NULL OR v_data->>'nonce_hex' !~ '^[0-9a-f]{24}$'
        OR v_data->>'ciphertext_hex' IS NULL OR v_data->>'ciphertext_hex' !~ '^[0-9a-f]+$'
        OR length(v_data->>'ciphertext_hex') NOT BETWEEN 34 AND 8224
        OR length(v_data->>'ciphertext_hex') % 2 <> 0 THEN
        RETURN '{"success":false,"code":"NATIVE_CONNECTION_INVALID"}';
    END IF;
    PERFORM pg_advisory_xact_lock(44110,hashtext(lower(v_name)));
    IF EXISTS (
        SELECT 1 FROM ca_studio.object_catalog WHERE object_type='CONNECTION'
        AND lower(object_name)=lower(v_name) AND object_id<>p_id
    ) THEN
        RETURN '{"success":false,"code":"STUDIO_CONNECTION_DUPLICATE"}';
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

    IF v_action='CREATE' THEN
        INSERT INTO ca_studio.object_catalog(object_type,object_id,object_name,object_status,created_by)
        VALUES ('CONNECTION',p_id,v_name,'NATIVE_CONNECTION',p_actor);
        INSERT INTO ca_studio.object_owner(object_type,object_id,owner_user_id)
        VALUES ('CONNECTION',p_id,p_actor);
    ELSE
        UPDATE ca_studio.object_catalog SET object_name=v_name,current_version=current_version+1,updated_at=now()
        WHERE object_type='CONNECTION' AND object_id=p_id;
    END IF;
    INSERT INTO ca_studio.connection_metadata(
        connection_id,connector_type,server_host,server_port,database_name,login_username,
        encrypt_transport,trust_server_certificate,connection_timeout_seconds,is_active,credential_state
    ) VALUES (
        p_id,v_data->>'connector_type',v_data->>'server_host',(v_data->>'server_port')::integer,
        v_data->>'database_name',v_data->>'login_username',(v_data->>'encrypt_transport')::boolean,
        (v_data->>'trust_server_certificate')::boolean,(v_data->>'connection_timeout_seconds')::integer,false,'READY'
    )
    ON CONFLICT (connection_id) DO UPDATE SET server_host=excluded.server_host,server_port=excluded.server_port,
        database_name=excluded.database_name,login_username=excluded.login_username,
        encrypt_transport=excluded.encrypt_transport,trust_server_certificate=excluded.trust_server_certificate,
        connection_timeout_seconds=excluded.connection_timeout_seconds,credential_state='READY';
    INSERT INTO ca_studio.connection_vault(connection_id,key_version,nonce,ciphertext)
        VALUES (p_id,2,decode(v_data->>'nonce_hex','hex'),decode(v_data->>'ciphertext_hex','hex'))
    ON CONFLICT (connection_id) DO UPDATE SET key_version=excluded.key_version,
        nonce=excluded.nonce,ciphertext=excluded.ciphertext,created_at=now();
    INSERT INTO ca_studio.change_audit(actor_user_id,action,object_type,object_id,result_code)
        VALUES (p_actor,CASE WHEN v_action='CREATE' THEN 'NATIVE_CONNECTION_CREATE' ELSE 'NATIVE_CONNECTION_REKEY' END,
                'CONNECTION',p_id,'VERIFIED_INACTIVE');
    RETURN jsonb_build_object('success',true,'connection_id',p_id,'is_active',false,'credential_state','READY');
END
$connections$;

REVOKE ALL ON FUNCTION ca_studio.c1_native_connections(uuid,uuid,bigint,uuid,text,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION ca_studio.c1_native_connections(uuid,uuid,bigint,uuid,text,text) TO coreanalytics_app;
