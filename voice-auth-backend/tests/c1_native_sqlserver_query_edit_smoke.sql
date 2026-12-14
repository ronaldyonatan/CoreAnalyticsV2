-- Run inside a transaction and ROLLBACK; uses only the local test dataset.
CREATE TEMP TABLE query_edit_test ON COMMIT DROP AS
WITH data AS (
    SELECT c.object_id dataset,o.owner_user_id actor,c.current_version version,q.query_text old_query,s.secret,
           extract(epoch FROM clock_timestamp())::bigint epoch,gen_random_uuid() get_nonce,gen_random_uuid() update_nonce
    FROM ca_studio.object_catalog c JOIN ca_studio.object_owner o USING(object_type,object_id)
    JOIN ca_studio.dataset_query_definition q ON q.dataset_id=c.object_id
    CROSS JOIN ca_studio_preview.signing_secret s
    WHERE c.object_type='DATASET' AND c.object_name='Uji JOIN SQL lokal' AND s.singleton=1 LIMIT 1
), payloads AS (
    SELECT *, '{"action":"GET"}'::text get_payload,
        jsonb_build_object('action','UPDATE','expected_version',version,'query',old_query||' ')::text update_payload FROM data
)
SELECT actor,dataset,version,old_query,epoch,get_nonce,update_nonce,get_payload,update_payload,
  encode(public.hmac(convert_to('studio-native-query-edit-v1|'||actor||'|'||dataset||'|'||epoch||'|'||get_nonce||'|'||get_payload,'UTF8'),secret,'sha256'),'hex') get_sig,
  encode(public.hmac(convert_to('studio-native-query-edit-v1|'||actor||'|'||dataset||'|'||epoch||'|'||update_nonce||'|'||update_payload,'UTF8'),secret,'sha256'),'hex') update_sig
FROM payloads;
GRANT SELECT ON query_edit_test TO coreanalytics_app;
SET SESSION AUTHORIZATION coreanalytics_app;
DO $test$
DECLARE item record; result jsonb;
BEGIN
  SELECT * INTO STRICT item FROM query_edit_test;
  ASSERT NOT has_table_privilege(current_user,'ca_studio.native_sql_query_history','SELECT');
  result:=ca_studio.c1_native_sqlserver_query_edit(item.actor,item.dataset,item.epoch,item.get_nonce,item.get_payload,item.get_sig);
  ASSERT result#>>'{data,query}'=item.old_query, result::text;
  ASSERT ca_studio.c1_native_sqlserver_query_edit(item.actor,item.dataset,item.epoch,item.update_nonce,item.update_payload,repeat('0',64))->>'success'='false';
  result:=ca_studio.c1_native_sqlserver_query_edit(item.actor,item.dataset,item.epoch,item.update_nonce,item.update_payload,item.update_sig);
  ASSERT (result#>>'{data,version}')::integer=item.version+1, result::text;
  ASSERT ca_studio.c1_native_sqlserver_query_edit(item.actor,item.dataset,item.epoch,item.update_nonce,item.update_payload,item.update_sig)->>'success'='false';
END
$test$;
RESET SESSION AUTHORIZATION;
DO $test$
DECLARE item record; context jsonb;
BEGIN
  SELECT * INTO STRICT item FROM query_edit_test;
  ASSERT EXISTS (SELECT 1 FROM ca_studio.native_sql_query_history WHERE dataset_id=item.dataset AND version=item.version AND query_text=item.old_query);
  context:=ca_studio.c1_pipeline_input_context(item.actor,item.dataset,true);
  ASSERT context->>'query_text'=item.old_query||' ',context::text;
END
$test$;
