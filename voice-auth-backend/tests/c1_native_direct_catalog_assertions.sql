CREATE FUNCTION public.test_direct_catalog(actor uuid)
RETURNS jsonb LANGUAGE plpgsql AS $test$
DECLARE
    epoch bigint := extract(epoch FROM clock_timestamp())::bigint;
    nonce uuid := gen_random_uuid();
BEGIN
    RETURN ca_studio.c1_native_direct_catalog(actor,epoch,nonce,encode(public.hmac(
        convert_to(actor::text||'|DATASET|*|'||epoch||'|'||nonce,'UTF8'),
        convert_to(repeat('x',32),'UTF8'),'sha256'),'hex'));
END
$test$;

SET SESSION AUTHORIZATION coreanalytics_app;
DO $test$
DECLARE
    owner_id uuid := '00000000-0000-0000-0000-000000000001';
    outsider uuid := '00000000-0000-0000-0000-000000000002';
    source_id uuid := '00000000-0000-0000-0000-000000000060';
    dataset_id uuid := '00000000-0000-0000-0000-000000000062';
    rows jsonb;
BEGIN
    ASSERT public.test_direct_catalog(outsider)->'data'='[]'::jsonb;
    ASSERT public.test_direct_catalog(owner_id)#>>'{data,0,dataset_name}'='Isolated native dataset';
    ASSERT public.test_direct_dataset(owner_id,source_id,dataset_id,
        '{"action":"SAVE","connection_version":7,"dataset_name":"Dataset from main menu",
          "source_schema":"public","source_name":"fixture","source_type":"BASE TABLE","description":"Test description"}')
        ->>'success'='true';
    ASSERT public.test_connection_runtime(owner_id,source_id,'DEACTIVATE')->>'is_active'='false';
    rows := public.test_direct_catalog(owner_id)->'data';
    ASSERT jsonb_array_length(rows)=2;
    ASSERT EXISTS (SELECT 1 FROM jsonb_array_elements(rows) row
        WHERE row->>'dataset_id'=dataset_id::text AND row->>'description'='Test description'
          AND row->>'origin_type'='NATIVE_DIRECT' AND row->>'storage_status'='INACTIVE');
    ASSERT NOT has_table_privilege(current_user,'ca_studio.connection_vault','SELECT');
END
$test$;
RESET SESSION AUTHORIZATION;
