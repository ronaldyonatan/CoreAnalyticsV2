-- Release only an encrypted envelope to a separately authorized worker lease.
-- Not granted or enabled until dataset execution is fully integrated.
CREATE FUNCTION ca_studio.c1_pipeline_direct_source_target(
    p_run uuid,p_worker uuid,p_generation bigint,p_dataset uuid,p_dataset_version integer,p_connection_version integer
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $target$
DECLARE
    v_source jsonb;
    v_result jsonb;
    v_denied jsonb := '{"success":false,"code":"BATCH_SOURCE_NOT_AVAILABLE"}';
BEGIN
    v_source:=ca_studio.c1_pipeline_direct_source(p_run,p_worker,p_generation,p_dataset);
    IF v_source->>'success' IS DISTINCT FROM 'true'
       OR (v_source#>>'{data,dataset_version}')::integer IS DISTINCT FROM p_dataset_version
       OR (v_source#>>'{data,connection_version}')::integer IS DISTINCT FROM p_connection_version THEN RETURN v_denied; END IF;
    SELECT jsonb_build_object('success',true,'target',jsonb_build_object(
        'connector_type',m.connector_type,'server_host',m.server_host,'server_port',m.server_port,
        'database_name',m.database_name,'login_username',m.login_username,'encrypt_transport',m.encrypt_transport,
        'trust_server_certificate',m.trust_server_certificate,'connection_timeout_seconds',m.connection_timeout_seconds),
        'nonce_hex',encode(v.nonce,'hex'),'ciphertext_hex',encode(v.ciphertext,'hex')) INTO v_result
    FROM ca_studio.connection_metadata m
    JOIN ca_studio.connection_vault v ON v.connection_id=m.connection_id AND v.key_version=2
    JOIN ca_studio.object_catalog c ON c.object_type='CONNECTION' AND c.object_id=m.connection_id
    WHERE m.connection_id=(v_source#>>'{data,connection_id}')::uuid AND c.current_version=p_connection_version
      AND m.is_active AND m.credential_state='READY';
    RETURN coalesce(v_result,v_denied);
EXCEPTION WHEN data_exception THEN RETURN v_denied;
END
$target$;
REVOKE ALL ON FUNCTION ca_studio.c1_pipeline_direct_source_target(uuid,uuid,bigint,uuid,integer,integer) FROM PUBLIC,coreanalytics_app;
