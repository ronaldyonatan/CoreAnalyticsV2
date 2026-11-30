DELETE FROM ca_studio.row_access_policy WHERE dataset_id='00000000-0000-0000-0000-000000000061';
UPDATE ca_studio.connection_metadata SET is_active=true,credential_state='READY'
WHERE connection_id='00000000-0000-0000-0000-000000000060';
INSERT INTO ca_studio.object_share(object_type,object_id,principal_type,principal_id,access_role)
VALUES ('DATASET','00000000-0000-0000-0000-000000000061','USER','00000000-0000-0000-0000-000000000002','VIEWER')
ON CONFLICT DO NOTHING;

CREATE FUNCTION public.test_dataset_pdp(actor uuid,dataset uuid,command jsonb,tamper boolean DEFAULT false)
RETURNS jsonb LANGUAGE plpgsql AS $test$
DECLARE
    epoch bigint := extract(epoch FROM clock_timestamp())::bigint;
    nonce uuid := gen_random_uuid();
    payload text := command::text;
    signature text := encode(public.hmac(convert_to('studio-dataset-pdp-v1|'||actor||'|DATASET|'||dataset||'|'||
        epoch||'|'||nonce||'|'||payload,'UTF8'),convert_to(repeat('x',32),'UTF8'),'sha256'),'hex');
BEGIN
    RETURN ca_studio.c1_native_dataset_pdp(actor,dataset,epoch,nonce,payload,
        CASE WHEN tamper THEN repeat('0',64) ELSE signature END);
END
$test$;

SET SESSION AUTHORIZATION coreanalytics_app;
DO $test$
DECLARE
    owner_id uuid := '00000000-0000-0000-0000-000000000001';
    outsider uuid := '00000000-0000-0000-0000-000000000002';
    dataset uuid := '00000000-0000-0000-0000-000000000061';
    imported uuid := '00000000-0000-0000-0000-000000000052';
    resolve_cmd jsonb := '{"action":"RESOLVE"}';
BEGIN
    ASSERT public.test_dataset_pdp(outsider,dataset,resolve_cmd)->>'success'='false';
    ASSERT public.test_dataset_pdp(owner_id,imported,resolve_cmd)->>'success'='false';
    ASSERT public.test_dataset_pdp(owner_id,dataset,resolve_cmd,true)->>'success'='false';
    ASSERT public.test_dataset_pdp(owner_id,dataset,resolve_cmd)#>'{data,restriction}'='{"protected":false}';
END
$test$;
RESET SESSION AUTHORIZATION;

INSERT INTO ca_studio.object_share(object_type,object_id,principal_type,principal_id,access_role)
VALUES ('CONNECTION','00000000-0000-0000-0000-000000000060','USER','00000000-0000-0000-0000-000000000002','VIEWER')
ON CONFLICT DO NOTHING;
INSERT INTO ca_identity.user_group(group_id,is_active,group_code,group_name)
VALUES ('00000000-0000-0000-0000-000000000012',true,'PDP_VIEWERS','PDP viewers');
INSERT INTO ca_identity.user_group_member VALUES
    ('00000000-0000-0000-0000-000000000002','00000000-0000-0000-0000-000000000012');
SET SESSION AUTHORIZATION coreanalytics_app;
DO $test$
DECLARE
    owner_id uuid := '00000000-0000-0000-0000-000000000001';
    viewer uuid := '00000000-0000-0000-0000-000000000002';
    admin_id uuid := '00000000-0000-0000-0000-000000000003';
    dataset uuid := '00000000-0000-0000-0000-000000000061';
    connection uuid := '00000000-0000-0000-0000-000000000060';
    chart uuid := gen_random_uuid();
    resolve_cmd jsonb := '{"action":"RESOLVE"}';
    detail jsonb;
    connection_version integer;
    token text;
    draft jsonb;
    activation jsonb;
BEGIN
    ASSERT NOT has_table_privilege(current_user,'ca_studio.row_access_policy','SELECT,UPDATE');
    ASSERT NOT has_table_privilege(current_user,'ca_studio.connection_vault','SELECT');
    ASSERT public.test_dataset_pdp(viewer,dataset,'{"action":"GET"}')->>'success'='false';
    ASSERT public.test_connection_runtime(viewer,connection,'SOURCE_TARGET')->>'success'='false';
    ASSERT public.test_dataset_pdp(viewer,dataset,resolve_cmd)->>'success'='false';
    detail := public.test_dataset_pdp(owner_id,dataset,resolve_cmd)->'data';
    token := detail->>'token';
    connection_version := (detail->>'connection_version')::integer;
    ASSERT detail->'restriction'='{"protected":false}';
    ASSERT public.test_direct_catalog(viewer)->'data' @> jsonb_build_array(
        jsonb_build_object('dataset_id',dataset,'effective_role','VIEWER'));
    ASSERT public.test_dataset_pdp(owner_id,dataset,'{"action":"DIRECTORY","principal_type":"USER","search":"","page":1}')
        ->'data' @> jsonb_build_array(jsonb_build_object('user_id',viewer));
    draft := jsonb_build_object('action','SAVE','expected_version',0,'connection_version',connection_version,'policy',
        '{"column":"category","grants":[{"principal_type":"USER","principal_id":"00000000-0000-0000-0000-000000000002","values":["retail"]},
           {"principal_type":"GROUP","principal_id":"00000000-0000-0000-0000-000000000012","values":["travel"]}]}'::jsonb);
    ASSERT public.test_dataset_pdp(viewer,dataset,draft)->>'success'='false';
    ASSERT public.test_dataset_pdp(owner_id,dataset,draft)#>>'{data,active}'='false';
    ASSERT public.test_dataset_pdp(owner_id,dataset,draft)->>'code'='ROW_ACCESS_VERSION_CONFLICT';
    activation := jsonb_build_object('action','STATE','expected_version',1,'active',true,'connection_version',connection_version);
    ASSERT public.test_dataset_pdp(owner_id,dataset,activation)#>>'{data,version}'='2';
    ASSERT public.test_dataset_pdp(owner_id,dataset,jsonb_build_object('action','RECHECK','token',token))->>'success'='false';
    detail := public.test_dataset_pdp(viewer,dataset,resolve_cmd)->'data';
    ASSERT detail->'restriction'='{"protected":true,"column":"category","values":["retail","travel"]}';
    ASSERT public.test_dataset_pdp(admin_id,dataset,resolve_cmd)#>'{data,restriction}'
        ='{"protected":true,"column":"category","values":[]}';
    ASSERT public.test_dataset_pdp(viewer,dataset,jsonb_build_object('action','RECHECK','token',detail->>'token'))
        ='{"success":true}'::jsonb;
    ASSERT public.test_direct_dataset(owner_id,connection,dataset,'{"action":"GET"}')->>'success'='false';
    ASSERT public.test_chart_draft(viewer,chart,jsonb_build_object('action','CREATE','name','PDP fixture',
        'config',jsonb_build_object('dataset_id',dataset,'dataset_kind','DIRECT','dimension','category',
            'aggregation','count','chart_type','bar')))->>'success'='true';
    ASSERT public.test_dataset_pdp(owner_id,dataset,'{"action":"STATE","active":false,"expected_version":2}')
        #>>'{data,active}'='false';
    ASSERT public.test_dataset_pdp(viewer,dataset,resolve_cmd)->>'success'='false';
    ASSERT public.test_dataset_pdp(admin_id,dataset,resolve_cmd)#>'{data,restriction}'='{"protected":false}';
END
$test$;
RESET SESSION AUTHORIZATION;
