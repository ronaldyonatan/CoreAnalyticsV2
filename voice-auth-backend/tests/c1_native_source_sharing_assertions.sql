CREATE FUNCTION public.test_source_sharing(actor uuid,kind text,oid uuid,command jsonb,tamper boolean DEFAULT false)
RETURNS jsonb LANGUAGE plpgsql AS $test$
DECLARE
    epoch bigint := extract(epoch FROM clock_timestamp())::bigint;
    nonce uuid := gen_random_uuid();
    payload text := command::text;
    signature text := encode(public.hmac(convert_to('studio-source-sharing-v1|'||actor||'|'||kind||'|'||oid||'|'||
        epoch||'|'||nonce||'|'||payload,'UTF8'),convert_to(repeat('x',32),'UTF8'),'sha256'),'hex');
BEGIN
    RETURN ca_studio.c1_native_source_sharing(actor,kind,oid,epoch,nonce,payload,
        CASE WHEN tamper THEN repeat('0',64) ELSE signature END);
END
$test$;

SET SESSION AUTHORIZATION coreanalytics_app;
DO $test$
DECLARE
    owner_id uuid := '00000000-0000-0000-0000-000000000001';
    viewer uuid := '00000000-0000-0000-0000-000000000002';
    dataset uuid := '00000000-0000-0000-0000-000000000061';
    connection uuid := '00000000-0000-0000-0000-000000000060';
    imported uuid := '00000000-0000-0000-0000-000000000052';
    group_id uuid := '00000000-0000-0000-0000-000000000012';
    get_cmd jsonb := '{"action":"GET"}';
    search_cmd jsonb := '{"action":"DIRECTORY","principal_type":"USER","search":"fixture-viewer"}';
    epoch bigint := extract(epoch FROM clock_timestamp())::bigint;
    nonce uuid := gen_random_uuid();
    grant_text text := jsonb_build_object('action','SHARE','principal_type','GROUP',
        'principal_id',group_id,'access_role','VIEWER')::text;
    revoke_text text := jsonb_build_object('action','REVOKE','principal_type','GROUP','principal_id',group_id)::text;
    signature text;
BEGIN
    ASSERT public.test_source_sharing(owner_id,'DATASET',dataset,get_cmd,true)->>'success'='false';
    ASSERT public.test_source_sharing(owner_id,'DATASET',imported,get_cmd)->>'success'='false';
    ASSERT public.test_source_sharing(viewer,'DATASET',dataset,get_cmd)->'data'
        @> '{"can_manage":false,"effective_role":"VIEWER","shares":[]}';
    ASSERT public.test_source_sharing(viewer,'DATASET',dataset,search_cmd)->>'success'='false';
    ASSERT public.test_source_sharing(owner_id,'DATASET',dataset,search_cmd)#>>'{data,0,id}'=viewer::text;
    ASSERT public.test_source_sharing(owner_id,'CONNECTION',connection,
        '{"action":"DIRECTORY","principal_type":"GROUP","search":"PDP viewers"}')#>>'{data,0,id}'=group_id::text;
    ASSERT public.test_source_sharing(owner_id,'CONNECTION',connection,get_cmd)->'data'
        @> jsonb_build_object('can_manage',true,'shares',jsonb_build_array(jsonb_build_object('id',viewer,'kind','USER')));
    signature := encode(public.hmac(convert_to('studio-access-v1|'||owner_id||'|DATASET|'||dataset||'|'||
        epoch||'|'||nonce||'|'||grant_text,'UTF8'),convert_to(repeat('x',32),'UTF8'),'sha256'),'hex');
    ASSERT ca_studio.c1_native_change_access(owner_id,'DATASET',dataset,epoch,nonce,grant_text,signature);
    ASSERT public.test_source_sharing(owner_id,'DATASET',dataset,get_cmd)#>'{data,shares}'
        @> jsonb_build_array(jsonb_build_object('id',group_id,'kind','GROUP','access_role','VIEWER'));
    nonce := gen_random_uuid();
    signature := encode(public.hmac(convert_to('studio-access-v1|'||owner_id||'|DATASET|'||dataset||'|'||
        epoch||'|'||nonce||'|'||revoke_text,'UTF8'),convert_to(repeat('x',32),'UTF8'),'sha256'),'hex');
    ASSERT ca_studio.c1_native_change_access(owner_id,'DATASET',dataset,epoch,nonce,revoke_text,signature);
    ASSERT NOT (public.test_source_sharing(owner_id,'DATASET',dataset,get_cmd)#>'{data,shares}'
        @> jsonb_build_array(jsonb_build_object('id',group_id)));
END
$test$;
RESET SESSION AUTHORIZATION;
