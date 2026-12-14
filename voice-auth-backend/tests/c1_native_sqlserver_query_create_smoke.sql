-- Run in a transaction against a disposable or local database and ROLLBACK.
-- The test creates no durable objects or jobs.
CREATE TEMP TABLE query_create_test ON COMMIT DROP AS
WITH ctx AS (
  SELECT o.owner_user_id AS actor,c.object_id AS connection,c.current_version AS version,
         gen_random_uuid() AS dataset,gen_random_uuid() AS nonce,gen_random_uuid() AS refresh_nonce,
         extract(epoch FROM clock_timestamp())::bigint AS epoch,s.secret
  FROM ca_studio.object_catalog c JOIN ca_studio.object_owner o USING(object_type,object_id)
  JOIN ca_studio.connection_metadata m ON m.connection_id=c.object_id
  CROSS JOIN ca_studio_preview.signing_secret s
  WHERE c.object_type='CONNECTION' AND c.object_name='172.16.20.174 - read only'
    AND m.connector_type='sqlserver' AND m.is_active AND s.singleton=1 LIMIT 1
), signed AS (
  SELECT *,jsonb_build_object('connection_id',connection,'connection_version',version,
    'dataset_name','__temporary_query_create_smoke__','description','',
    'query','SELECT 1 AS value')::text AS payload FROM ctx
)
SELECT actor,dataset,nonce,epoch,payload,refresh_nonce,
  encode(public.hmac(convert_to('studio-native-query-create-v1|'||actor||'|DATASET|'||dataset||'|'||epoch||'|'||nonce||'|'||payload,'UTF8'),secret,'sha256'),'hex') AS signature,
  '{"action":"REFRESH","request_id":"00000000-0000-0000-0000-0000000000e8"}' AS refresh_payload,
  encode(public.hmac(convert_to('studio-native-stored-v1|'||actor||'|DATASET|'||dataset||'|'||epoch||'|'||refresh_nonce||'|'||
    '{"action":"REFRESH","request_id":"00000000-0000-0000-0000-0000000000e8"}','UTF8'),secret,'sha256'),'hex') AS refresh_signature
FROM signed;
GRANT SELECT ON query_create_test TO coreanalytics_app;
SET SESSION AUTHORIZATION coreanalytics_app;
DO $test$
DECLARE item record; result jsonb;
BEGIN
  SELECT * INTO STRICT item FROM query_create_test;
  ASSERT NOT has_table_privilege(current_user,'ca_studio.dataset_query_definition','SELECT');
  result := ca_studio.c1_native_sqlserver_query_create(item.actor,item.dataset,item.epoch,item.nonce,item.payload,repeat('0',64));
  ASSERT result->>'success'='false', result::text;
  result := ca_studio.c1_native_sqlserver_query_create(item.actor,item.dataset,item.epoch,item.nonce,item.payload,item.signature);
  ASSERT result->>'success'='true', result::text;
  ASSERT result#>>'{data,dataset_id}'=item.dataset::text;
  result := ca_studio.c1_native_sqlserver_query_create(item.actor,item.dataset,item.epoch,item.nonce,item.payload,item.signature);
  ASSERT result->>'success'='false', result::text;
  result := ca_studio.c1_native_stored_dataset(item.actor,item.dataset,item.epoch,item.refresh_nonce,item.refresh_payload,item.refresh_signature);
  ASSERT result#>>'{data,run_status}'='QUEUED', result::text;
END
$test$;
RESET SESSION AUTHORIZATION;
DO $test$
DECLARE item record; context jsonb;
BEGIN
  SELECT * INTO STRICT item FROM query_create_test;
  ASSERT EXISTS (SELECT 1 FROM ca_studio.dataset_source_binding b JOIN ca_studio.dataset_query_definition q USING(dataset_id)
    WHERE b.dataset_id=item.dataset AND b.source_kind='QUERY' AND b.access_mode='STORED'
      AND q.query_text='SELECT 1 AS value');
  context := ca_studio.c1_pipeline_input_context(item.actor,item.dataset,true);
  ASSERT context->>'query_text'='SELECT 1 AS value', context::text;
  ASSERT context->>'query_digest'=encode(public.digest(convert_to('SELECT 1 AS value','UTF8'),'sha256'),'hex');
  ASSERT ca_studio.c1_pipeline_input_context(gen_random_uuid(),item.dataset,true) IS NULL;
  UPDATE ca_studio.dataset_query_definition SET query_text='SELECT 2 AS value' WHERE dataset_id=item.dataset;
  ASSERT ca_studio.c1_pipeline_input_context(item.actor,item.dataset,true) IS NULL;
END
$test$;
