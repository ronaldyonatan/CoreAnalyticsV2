CREATE FUNCTION public.test_connection_request(actor uuid, object_id uuid, command jsonb,
    nonce uuid DEFAULT gen_random_uuid(), tamper boolean DEFAULT false)
RETURNS jsonb LANGUAGE plpgsql AS $test$
DECLARE
    epoch bigint := extract(epoch FROM clock_timestamp())::bigint;
    payload text := command::text;
    signature text;
BEGIN
    signature := encode(public.hmac(convert_to('studio-connections-v1|' || actor || '|CONNECTION|' ||
        coalesce(object_id::text, '*') || '|' || epoch || '|' || nonce || '|' || payload, 'UTF8'),
        convert_to(repeat('x',32),'UTF8'), 'sha256'), 'hex');
    RETURN ca_studio.c1_native_connections(actor,object_id,epoch,nonce,
        CASE WHEN tamper THEN payload || ' ' ELSE payload END,signature);
END
$test$;

SET SESSION AUTHORIZATION coreanalytics_app;
DO $test$
DECLARE
    owner_id uuid := '00000000-0000-0000-0000-000000000001';
    outsider uuid := '00000000-0000-0000-0000-000000000002';
    admin_id uuid := '00000000-0000-0000-0000-000000000003';
    object_id uuid := '00000000-0000-0000-0000-000000000060';
    nonce uuid := gen_random_uuid();
    create_request jsonb := jsonb_build_object('action','CREATE','connection_name','Isolated native',
        'connector_type','postgresql','server_host','localhost','server_port',5432,
        'database_name','isolated','login_username','read_only','encrypt_transport',true,
        'trust_server_certificate',false,'connection_timeout_seconds',5,
        'nonce_hex',repeat('11',12),'ciphertext_hex',repeat('22',40));
    edit_request jsonb := create_request || '{"action":"EDIT","version":1,"connection_name":"Renamed native"}';
    result jsonb;
BEGIN
    ASSERT public.test_connection_request(owner_id,object_id,create_request,nonce,true)->>'success'='false';
    ASSERT public.test_connection_request(owner_id,object_id,create_request,nonce)->>'success'='true';
    ASSERT public.test_connection_request(owner_id,object_id,create_request,nonce)->>'success'='false';
    ASSERT public.test_connection_request(owner_id,gen_random_uuid(),create_request)->>'code'='STUDIO_CONNECTION_DUPLICATE';
    ASSERT public.test_connection_request(outsider,object_id,edit_request)->>'code'='NATIVE_CONNECTION_ACCESS_DENIED';
    ASSERT public.test_connection_request(admin_id,object_id,'{"action":"CHECK"}')->>'version'='1';
    ASSERT public.test_connection_request(outsider,NULL,'{"action":"LIST"}')->'data'='[]'::jsonb;
    result := public.test_connection_request(owner_id,NULL,'{"action":"LIST"}');
    ASSERT result#>>'{data,0,login_username}'='read_only';
    ASSERT result#>>'{data,0,credential_state}'='UNVERIFIED';
    ASSERT result#>>'{data,0,is_active}'='false';
    ASSERT result::text NOT LIKE '%ciphertext%' AND result::text NOT LIKE '%nonce%';
    ASSERT public.test_connection_request(owner_id,object_id,edit_request)->>'success'='true';
    ASSERT public.test_connection_request(owner_id,object_id,edit_request)->>'code'='NATIVE_CONNECTION_CHANGED';
    BEGIN
        PERFORM public.test_connection_request(owner_id,object_id,edit_request ||
            '{"version":2,"server_port":0,"connection_name":"Failed edit"}'::jsonb);
        RAISE EXCEPTION 'Expected rollback';
    EXCEPTION WHEN check_violation THEN NULL;
    END;
    ASSERT public.test_connection_request(owner_id,object_id,
        (edit_request - 'nonce_hex' - 'ciphertext_hex') || '{"version":2,"connection_name":"Metadata only"}')->>'credential_state'='UNVERIFIED';
    ASSERT public.test_connection_request(owner_id,object_id,
        (edit_request - 'nonce_hex' - 'ciphertext_hex') ||
        '{"version":3,"server_host":"other","connection_name":"Changed target"}')->>'credential_state'='REKEY_REQUIRED';
    ASSERT NOT has_table_privilege(current_user,'ca_studio.connection_vault','SELECT,INSERT,UPDATE');
END
$test$;
RESET SESSION AUTHORIZATION;

DO $test$
DECLARE
    oid uuid := '00000000-0000-0000-0000-000000000060';
BEGIN
    ASSERT (SELECT object_name FROM ca_studio.object_catalog WHERE object_id=oid)='Changed target';
    ASSERT (SELECT current_version FROM ca_studio.object_catalog WHERE object_id=oid)=4;
    ASSERT (SELECT key_version FROM ca_studio.connection_vault WHERE connection_id=oid)=2;
    ASSERT (SELECT count(*) FROM ca_studio.change_audit WHERE object_id=oid AND result_code='SAVED_INACTIVE')=4;
    ASSERT (SELECT encode(ciphertext,'hex') FROM ca_studio.connection_vault WHERE connection_id=oid)=repeat('22',40);
    ASSERT (SELECT credential_state FROM ca_studio.connection_metadata
        WHERE connection_id='00000000-0000-0000-0000-000000000050')='READY';
END
$test$;
