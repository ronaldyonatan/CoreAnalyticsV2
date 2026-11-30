INSERT INTO ca_studio.object_owner(object_type,object_id,owner_user_id)
VALUES ('CONNECTION','00000000-0000-0000-0000-000000000050','00000000-0000-0000-0000-000000000001'),
       ('DATASET','00000000-0000-0000-0000-000000000051','00000000-0000-0000-0000-000000000002'),
       ('DATASET','00000000-0000-0000-0000-000000000052','00000000-0000-0000-0000-000000000001');

CREATE FUNCTION public.test_dataset_snapshot(actor uuid,tamper boolean DEFAULT false)
RETURNS jsonb LANGUAGE plpgsql AS $test$
DECLARE
    epoch bigint := extract(epoch FROM clock_timestamp())::bigint;
    nonce uuid := gen_random_uuid();
    message text := actor||'|DATASET|*|'||epoch||'|'||nonce;
BEGIN
    RETURN ca_studio.c1_native_dataset_snapshot_read(actor,epoch,nonce,
        encode(public.hmac(convert_to(message||CASE WHEN tamper THEN '!' ELSE '' END,'UTF8'),
            convert_to(repeat('x',32),'UTF8'),'sha256'),'hex'));
END
$test$;

SET SESSION AUTHORIZATION coreanalytics_app;
DO $test$
DECLARE
    owner_id uuid := '00000000-0000-0000-0000-000000000001';
    outsider uuid := '00000000-0000-0000-0000-000000000002';
    result jsonb;
BEGIN
    result := public.test_dataset_snapshot(owner_id);
    ASSERT result->>'success'='true';
    ASSERT (result->'data') @> '[{"dataset_id":"00000000-0000-0000-0000-000000000052",
        "source_schema":"__coreanalytics_query__","access_mode":"STORED","origin_type":"BEAM_DATASET_SNAPSHOT"}]';
    ASSERT NOT EXISTS (SELECT 1 FROM jsonb_array_elements(result->'data') AS item
        WHERE item ? 'definition' OR item ? 'query_text' OR item ? 'server_host' OR item ? 'row_count');
    ASSERT public.test_dataset_snapshot(outsider)->'data'='[]'::jsonb;
    ASSERT public.test_dataset_snapshot(owner_id,true)->>'success'='false';
END
$test$;
RESET SESSION AUTHORIZATION;
