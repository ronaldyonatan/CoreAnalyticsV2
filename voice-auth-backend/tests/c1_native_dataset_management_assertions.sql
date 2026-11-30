CREATE FUNCTION public.test_dataset_management(actor uuid, dataset uuid, command jsonb)
RETURNS jsonb LANGUAGE plpgsql AS $test$
DECLARE
    epoch bigint := extract(epoch FROM clock_timestamp())::bigint;
    nonce uuid := gen_random_uuid();
    payload text := command::text;
    signature text;
BEGIN
    signature := encode(public.hmac(convert_to('studio-dataset-management-v1|' || actor || '|DATASET|' ||
        coalesce(dataset::text,'*') || '|' || epoch || '|' || nonce || '|' || payload,'UTF8'),
        convert_to(repeat('x',32),'UTF8'),'sha256'),'hex');
    RETURN ca_studio.c1_native_dataset_management(actor,dataset,epoch,nonce,payload,signature);
END
$test$;

SET SESSION AUTHORIZATION coreanalytics_app;
DO $test$
DECLARE
    owner_id uuid := '00000000-0000-0000-0000-000000000001';
    outsider uuid := '00000000-0000-0000-0000-000000000002';
    dataset_id uuid := '00000000-0000-0000-0000-000000000061';
    current_rev integer;
    dataset_entry jsonb;
    update_cmd jsonb;
    active_cmd jsonb := '{"action":"LIST"}';
    archived_cmd jsonb := '{"action":"ARCHIVED"}';
    all_cmd jsonb := '{"action":"ALL"}';
BEGIN
    ASSERT NOT has_table_privilege(current_user,'ca_studio.native_dataset_archive','SELECT,INSERT,DELETE');
    ASSERT public.test_dataset_management(outsider,dataset_id,'{"action":"GET"}')->>'code'='NATIVE_DATASET_ACCESS_DENIED';
    dataset_entry := jsonb_build_array(jsonb_build_object('dataset_id',dataset_id));
    ASSERT (public.test_dataset_management(owner_id,NULL,active_cmd)->'data') @> dataset_entry;
    current_rev := (public.test_dataset_management(owner_id,dataset_id,'{"action":"GET"}')#>>'{data,version}')::integer;
    update_cmd := jsonb_build_object('action','UPDATE','expected_version',current_rev,
        'dataset_name','Renamed fixture','description','Managed in native PostgreSQL');
    ASSERT (public.test_dataset_management(owner_id,dataset_id,update_cmd)#>>'{data,version}')::integer=current_rev+1;
    ASSERT public.test_dataset_management(owner_id,dataset_id,update_cmd)->>'code'='DATASET_VERSION_CONFLICT';
    ASSERT public.test_dataset_management(owner_id,dataset_id,jsonb_build_object(
        'action','ARCHIVE','expected_version',current_rev+1))#>>'{data,archived}'='true';
    ASSERT NOT ((public.test_dataset_management(owner_id,NULL,active_cmd)->'data') @> dataset_entry);
    ASSERT (public.test_dataset_management(owner_id,NULL,archived_cmd)->'data') @> dataset_entry;
    ASSERT (public.test_dataset_management(owner_id,NULL,all_cmd)->'data') @> dataset_entry;
    ASSERT NOT ((public.test_dataset_management(outsider,NULL,archived_cmd)->'data') @> dataset_entry);
    ASSERT public.test_dataset_management(owner_id,dataset_id,jsonb_build_object(
        'action','RESTORE','expected_version',current_rev+2))#>>'{data,archived}'='false';
    ASSERT (public.test_dataset_management(owner_id,NULL,active_cmd)->'data') @> dataset_entry;
    ASSERT public.test_dataset_management(owner_id,dataset_id,'{"action":"GET"}')->'data'
        @> '{"dataset_name":"Renamed fixture","description":"Managed in native PostgreSQL",
             "history":[{"action":"RESTORE"},{"action":"ARCHIVE"},{"action":"UPDATE"},{"action":"CREATE"}]}';
END
$test$;
RESET SESSION AUTHORIZATION;

DO $test$
BEGIN
    ASSERT EXISTS (
        SELECT 1 FROM ca_studio.dataset_source_binding b
        JOIN ca_studio.object_catalog c ON c.object_id=b.dataset_id AND c.object_type='DATASET'
        WHERE b.dataset_id='00000000-0000-0000-0000-000000000061'
          AND b.source_document_version=c.current_version AND b.source_name='fixture'
          AND c.object_status='NATIVE_DIRECT_DATASET'
    );
END
$test$;
