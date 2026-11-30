CREATE FUNCTION public.test_connection_runtime(actor uuid, object_id uuid, operation text,
    version integer DEFAULT NULL, nonce uuid DEFAULT gen_random_uuid(), tamper boolean DEFAULT false)
RETURNS jsonb LANGUAGE plpgsql AS $test$
DECLARE
    epoch bigint := extract(epoch FROM clock_timestamp())::bigint;
    signature text;
BEGIN
    signature := encode(public.hmac(convert_to('studio-runtime-v1|' || actor || '|CONNECTION|' ||
        object_id || '|' || epoch || '|' || nonce || '|' || operation || '|' || coalesce(version::text,'*'),'UTF8'),
        convert_to(repeat('x',32),'UTF8'), 'sha256'), 'hex');
    RETURN ca_studio.c1_native_connection_runtime(actor,object_id,epoch,nonce,
        CASE WHEN tamper THEN 'DEACTIVATE' ELSE operation END,version,signature);
END
$test$;

-- Stage an already encrypted credential in an isolated fixture.
UPDATE ca_studio.connection_metadata SET credential_state='UNVERIFIED'
    WHERE connection_id='00000000-0000-0000-0000-000000000060';

SET SESSION AUTHORIZATION coreanalytics_app;
DO $test$
DECLARE
    owner_id uuid := '00000000-0000-0000-0000-000000000001';
    outsider uuid := '00000000-0000-0000-0000-000000000002';
    object_id uuid := '00000000-0000-0000-0000-000000000060';
    legacy_id uuid := '00000000-0000-0000-0000-000000000050';
    nonce uuid := gen_random_uuid();
    result jsonb;
BEGIN
    ASSERT public.test_connection_runtime(outsider,object_id,'ACTIVATION_TARGET') =
        '{"success":false,"code":"NATIVE_CONNECTION_ACCESS_DENIED"}'::jsonb;
    ASSERT public.test_connection_runtime(owner_id,object_id,'SOURCE_TARGET')->>'code'='NATIVE_CONNECTION_INACTIVE';
    ASSERT public.test_connection_runtime(owner_id,object_id,'ACTIVATION_TARGET',NULL,gen_random_uuid(),true)->>'success'='false';
    result := public.test_connection_runtime(owner_id,object_id,'ACTIVATION_TARGET');
    ASSERT result->>'success'='true';
    ASSERT result->>'version'='4';
    ASSERT result->>'ciphertext_hex'=repeat('22',40);
    ASSERT public.test_connection_runtime(owner_id,object_id,'ACTIVATE',3)->>'code'='NATIVE_CONNECTION_CHANGED';
    ASSERT public.test_connection_runtime(owner_id,object_id,'ACTIVATE',4,nonce)->>'is_active'='true';
    ASSERT public.test_connection_runtime(owner_id,object_id,'CHECK_SOURCE',5)='{"success":true}'::jsonb;
    ASSERT public.test_connection_runtime(owner_id,object_id,'SOURCE_TARGET')->>'ciphertext_hex'=repeat('22',40);
    ASSERT public.test_connection_runtime(outsider,object_id,'SOURCE_TARGET')->>'success'='false';
    ASSERT public.test_connection_runtime(owner_id,object_id,'DEACTIVATE',NULL,nonce)->>'success'='false';
    ASSERT public.test_connection_runtime(owner_id,object_id,'DEACTIVATE')->>'is_active'='false';
    ASSERT public.test_connection_runtime(owner_id,object_id,'SOURCE_TARGET')->>'code'='NATIVE_CONNECTION_INACTIVE';
    ASSERT public.test_connection_runtime(owner_id,legacy_id,'ACTIVATION_TARGET')->>'success'='false';
    ASSERT NOT has_table_privilege(current_user,'ca_studio.connection_vault','SELECT');
END
$test$;
RESET SESSION AUTHORIZATION;
DO $test$
BEGIN
    ASSERT (SELECT count(*) FROM ca_studio.change_audit WHERE action IN
        ('NATIVE_CONNECTION_ACTIVATE','NATIVE_CONNECTION_DEACTIVATE')) = 2;
    ASSERT NOT EXISTS (SELECT 1 FROM ca_studio.connection_metadata WHERE is_active);
END
$test$;
