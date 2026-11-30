INSERT INTO ca_studio.object_catalog(object_type,object_id,object_name,object_status)
VALUES ('PIPELINE','00000000-0000-0000-0000-0000000000c1','Imported pipeline','SHADOW_CATALOG_ONLY');
INSERT INTO ca_studio.object_owner(object_type,object_id,owner_user_id)
VALUES ('PIPELINE','00000000-0000-0000-0000-0000000000c1','00000000-0000-0000-0000-000000000001');
INSERT INTO ca_studio.object_share(object_type,object_id,principal_type,principal_id,access_role)
VALUES ('PIPELINE','00000000-0000-0000-0000-0000000000c1','USER','00000000-0000-0000-0000-000000000002','VIEWER');
INSERT INTO ca_studio.object_document(object_type,object_id,version,document)
VALUES ('PIPELINE','00000000-0000-0000-0000-0000000000c1',1,
    '{"source":"BEAM","definition_state":"CURRENT_DEFINITION_NOT_HISTORY","definition":{"nodes":[{"id":"source","type":"pipeline","position":{"x":0,"y":0},"data":{"label":"Input Dataset","datasetId":"00000000-0000-0000-0000-000000000061"}}],"edges":[],"graph":null}}');

CREATE FUNCTION public.test_pipeline_snapshot(actor uuid,pipeline uuid)
RETURNS jsonb LANGUAGE plpgsql AS $test$
DECLARE
    epoch bigint := extract(epoch FROM clock_timestamp())::bigint;
    nonce uuid := gen_random_uuid();
    message text := actor||'|PIPELINE|'||coalesce(pipeline::text,'*')||'|'||epoch||'|'||nonce;
BEGIN
    RETURN ca_studio.c1_native_pipeline_snapshot_read(actor,pipeline,epoch,nonce,
        encode(public.hmac(convert_to(message,'UTF8'),convert_to(repeat('x',32),'UTF8'),'sha256'),'hex'));
END
$test$;
SET SESSION AUTHORIZATION coreanalytics_app;
DO $test$
DECLARE
    owner_id uuid := '00000000-0000-0000-0000-000000000001';
    outsider uuid := '00000000-0000-0000-0000-000000000002';
    pipeline uuid := '00000000-0000-0000-0000-0000000000c1';
BEGIN
    ASSERT public.test_pipeline_snapshot(owner_id,pipeline)#>>'{data,document,nodes,0,id}'='source';
    ASSERT EXISTS (SELECT 1 FROM jsonb_array_elements(public.test_pipeline_snapshot(owner_id,NULL)->'data') AS item
        WHERE item->>'pipeline_id'=pipeline::text AND NOT (item ? 'document'));
    ASSERT public.test_pipeline_snapshot(outsider,pipeline)->>'success'='false';
    ASSERT public.test_pipeline_snapshot(outsider,NULL)->'data'='[]'::jsonb;
END
$test$;
RESET SESSION AUTHORIZATION;
