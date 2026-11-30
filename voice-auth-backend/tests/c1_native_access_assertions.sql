INSERT INTO ca_studio_preview.signing_secret(singleton,secret)
VALUES (1, convert_to(repeat('x',32),'UTF8'));
INSERT INTO ca_identity.user_account VALUES
 ('00000000-0000-0000-0000-000000000001',true,false),
 ('00000000-0000-0000-0000-000000000002',true,false),
 ('00000000-0000-0000-0000-000000000003',true,false);
INSERT INTO ca_identity.user_group VALUES
 ('00000000-0000-0000-0000-000000000010',true),
 ('00000000-0000-0000-0000-000000000011',true);
INSERT INTO ca_identity.menu VALUES ('00000000-0000-0000-0000-000000000020','DATA_STUDIO',true);
INSERT INTO ca_identity.group_menu_access
SELECT group_id,'00000000-0000-0000-0000-000000000020',true FROM ca_identity.user_group;
INSERT INTO ca_identity.user_group_member
SELECT user_id,'00000000-0000-0000-0000-000000000010' FROM ca_identity.user_account;
INSERT INTO ca_identity.user_group_member VALUES
 ('00000000-0000-0000-0000-000000000003','00000000-0000-0000-0000-000000000011');
INSERT INTO ca_studio.object_admin_group VALUES ('00000000-0000-0000-0000-000000000011');
INSERT INTO ca_studio.object_catalog(object_type,object_id,object_name)
VALUES ('CHART','00000000-0000-0000-0000-000000000030','Isolated test chart');
INSERT INTO ca_studio.object_owner(object_type,object_id,owner_user_id)
VALUES ('CHART','00000000-0000-0000-0000-000000000030','00000000-0000-0000-0000-000000000001');

-- The signing helper exists only in the disposable database.
CREATE FUNCTION public.test_command(actor uuid, nonce uuid, command text, tamper boolean DEFAULT false)
RETURNS boolean LANGUAGE plpgsql AS $test$
DECLARE
    oid uuid := '00000000-0000-0000-0000-000000000030';
    epoch bigint := extract(epoch FROM clock_timestamp())::bigint;
    signature text;
BEGIN
    signature := encode(public.hmac(convert_to('studio-access-v1|' || actor || '|CHART|' ||
        oid || '|' || epoch || '|' || nonce || '|' || command,'UTF8'),
        convert_to(repeat('x',32),'UTF8'), 'sha256'), 'hex');
    RETURN ca_studio.c1_native_change_access(actor,'CHART',oid,epoch,nonce,
        CASE WHEN tamper THEN command || ' ' ELSE command END,signature);
END
$test$;

CREATE FUNCTION public.test_history(actor uuid) RETURNS jsonb LANGUAGE plpgsql AS $test$
DECLARE
    oid uuid := '00000000-0000-0000-0000-000000000030';
    epoch bigint := extract(epoch FROM clock_timestamp())::bigint;
    nonce uuid := gen_random_uuid();
    signature text;
BEGIN
    signature := encode(public.hmac(convert_to(actor || '|CHART|' || oid || '|' ||
        epoch || '|' || nonce, 'UTF8'), convert_to(repeat('x',32),'UTF8'), 'sha256'), 'hex');
    RETURN ca_studio.c1_native_object_history(actor,'CHART',oid,epoch,nonce,signature);
END
$test$;

SET SESSION AUTHORIZATION coreanalytics_app;
DO $test$
DECLARE
    owner_id uuid := '00000000-0000-0000-0000-000000000001';
    outsider uuid := '00000000-0000-0000-0000-000000000002';
    admin_id uuid := '00000000-0000-0000-0000-000000000003';
    nonce uuid := gen_random_uuid();
    share text := jsonb_build_object('action','SHARE','principal_type','USER',
        'principal_id',outsider,'access_role','EDITOR')::text;
    transfer text := jsonb_build_object('action','TRANSFER','principal_type','USER',
        'principal_id',outsider)::text;
BEGIN
    ASSERT NOT has_table_privilege(current_user, 'ca_studio.connection_vault','SELECT');
    ASSERT NOT has_table_privilege(current_user, 'ca_studio.object_owner','UPDATE');
    ASSERT NOT public.test_command(outsider, gen_random_uuid(), share);
    ASSERT public.test_history(outsider) IS NULL;
    ASSERT NOT public.test_command(owner_id, nonce, share, true);
    ASSERT public.test_command(owner_id, nonce, share);
    ASSERT NOT public.test_command(owner_id, nonce, share);
    ASSERT public.test_history(outsider) = '{"versions":[]}'::jsonb;
    ASSERT jsonb_array_length(public.test_history(owner_id)->'audit') = 1;
    ASSERT NOT public.test_command(outsider, gen_random_uuid(), share);
    ASSERT NOT public.test_command(owner_id, gen_random_uuid(), transfer);
    ASSERT public.test_command(admin_id, gen_random_uuid(), transfer);
    ASSERT NOT public.test_command(owner_id, gen_random_uuid(), share);
    BEGIN
        ASSERT public.test_command(outsider, gen_random_uuid(),
            jsonb_build_object('action','REVOKE','principal_type','USER','principal_id',outsider)::text);
        RAISE SQLSTATE 'P0100';
    EXCEPTION WHEN SQLSTATE 'P0100' THEN
        NULL;
    END;
END
$test$;
RESET SESSION AUTHORIZATION;
DO $test$
BEGIN
    ASSERT (SELECT count(*) FROM ca_studio.change_audit) = 2;
    ASSERT (SELECT count(*) FROM ca_studio.object_share) = 1;
    ASSERT (SELECT owner_user_id FROM ca_studio.object_owner)
        = '00000000-0000-0000-0000-000000000002'::uuid;
END
$test$;
