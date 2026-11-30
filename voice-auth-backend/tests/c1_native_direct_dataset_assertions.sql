CREATE FUNCTION public.test_direct_dataset(actor uuid, connection_id uuid, dataset_id uuid, command jsonb,
    tamper boolean DEFAULT false) RETURNS jsonb LANGUAGE plpgsql AS $test$
DECLARE
    epoch bigint := extract(epoch FROM clock_timestamp())::bigint;
    nonce uuid := gen_random_uuid();
    payload text := command::text;
    signature text;
BEGIN
    signature := encode(public.hmac(convert_to('studio-direct-dataset-v1|' || actor || '|' || connection_id ||
        '|' || coalesce(dataset_id::text,'*') || '|' || epoch || '|' || nonce || '|' || payload,'UTF8'),
        convert_to(repeat('x',32),'UTF8'), 'sha256'),'hex');
    RETURN ca_studio.c1_native_direct_dataset(actor,connection_id,dataset_id,epoch,nonce,
        CASE WHEN tamper THEN payload || ' ' ELSE payload END,signature);
END
$test$;

SET SESSION AUTHORIZATION coreanalytics_app;
DO $test$
DECLARE
    owner_id uuid := '00000000-0000-0000-0000-000000000001';
    outsider uuid := '00000000-0000-0000-0000-000000000002';
    source_id uuid := '00000000-0000-0000-0000-000000000060';
    dataset_id uuid := '00000000-0000-0000-0000-000000000061';
    save jsonb := '{"action":"SAVE","connection_version":7,"dataset_name":"Isolated native dataset",
                    "source_schema":"public","source_name":"fixture","source_type":"BASE TABLE"}';
BEGIN
    ASSERT public.test_direct_dataset(owner_id,source_id,NULL,'{"action":"LIST"}')->>'code'='NATIVE_CONNECTION_INACTIVE';
    ASSERT public.test_connection_runtime(owner_id,source_id,'ACTIVATE',6)->>'is_active'='true';
    ASSERT public.test_direct_dataset(owner_id,source_id,dataset_id,save,true)->>'success'='false';
    ASSERT public.test_direct_dataset(outsider,source_id,dataset_id,save)->>'success'='false';
    ASSERT public.test_direct_dataset(owner_id,source_id,dataset_id,save || '{"connection_version":6}')
        ->>'code'='NATIVE_CONNECTION_CHANGED';
    ASSERT public.test_direct_dataset(owner_id,source_id,dataset_id,save)->>'dataset_id'=dataset_id::text;
    ASSERT public.test_direct_dataset(owner_id,source_id,gen_random_uuid(),save)->>'code'='NATIVE_DATASET_DUPLICATE';
    ASSERT public.test_direct_dataset(owner_id,source_id,NULL,'{"action":"LIST"}')#>>'{data,0,name}'='fixture';
    ASSERT public.test_direct_dataset(owner_id,source_id,dataset_id,'{"action":"GET"}')#>>'{data,0,name}'='fixture';
    ASSERT public.test_direct_dataset(outsider,source_id,dataset_id,'{"action":"GET"}')->>'success'='false';
    ASSERT NOT has_table_privilege(current_user,'ca_studio.dataset_source_binding','INSERT,SELECT');
END
$test$;
RESET SESSION AUTHORIZATION;
INSERT INTO ca_studio.row_access_policy(dataset_id,version,policy,enabled)
VALUES ('00000000-0000-0000-0000-000000000061',1,'{}',true);
SET SESSION AUTHORIZATION coreanalytics_app;
DO $test$
BEGIN
    ASSERT public.test_direct_dataset('00000000-0000-0000-0000-000000000001',
        '00000000-0000-0000-0000-000000000060','00000000-0000-0000-0000-000000000061',
        '{"action":"GET"}')->>'code'='NATIVE_DATASET_ACCESS_DENIED';
END
$test$;
RESET SESSION AUTHORIZATION;
