BEGIN;
INSERT INTO ca_studio.object_catalog(object_type,object_id,object_name,object_status,current_version)
VALUES ('CHART','00000000-0000-0000-0000-0000000000f3','Imported chart','SHADOW_CATALOG_ONLY',1),
    ('PIPELINE','00000000-0000-0000-0000-0000000000f4','Source pipeline','SHADOW_CATALOG_ONLY',4);
INSERT INTO ca_studio.object_owner(object_type,object_id,owner_user_id)
VALUES ('CHART','00000000-0000-0000-0000-0000000000f3','00000000-0000-0000-0000-000000000001'),
    ('PIPELINE','00000000-0000-0000-0000-0000000000f4','00000000-0000-0000-0000-000000000001');
INSERT INTO ca_studio.object_document(object_type,object_id,version,document)
VALUES ('CHART','00000000-0000-0000-0000-0000000000f3',1,
    '{"source":"BEAM","definition":{"dataset_kind":"PARQUET","dataset_id":"00000000-0000-0000-0000-0000000000f5"}}');
INSERT INTO ca_studio.beam_pipeline_job_history(run_id,pipeline_id,version,status,created_at)
VALUES ('00000000-0000-0000-0000-0000000000f6','00000000-0000-0000-0000-0000000000f4',2,'SUCCEEDED',now());
INSERT INTO ca_studio.beam_verified_object(object_type,object_id,catalog_version,source_payload)
VALUES ('PIPELINE','00000000-0000-0000-0000-0000000000f4',4,
    '{"access":{},"source_version":4,"pinned_revisions":{"2":{}}}'),
    ('DATASET','00000000-0000-0000-0000-000000000052',1,'{"pdp":{"active":false}}'),
    ('CHART','00000000-0000-0000-0000-0000000000f3',1,jsonb_build_object('access','{}'::jsonb,
      'parquet',jsonb_build_object('status','PARQUET_MANIFEST_VERIFIED','reference',jsonb_build_object(
        'output_version_id','00000000-0000-0000-0000-0000000000f5','run_id','00000000-0000-0000-0000-0000000000f6',
        'pipeline_id','00000000-0000-0000-0000-0000000000f4','version',2,
        'source_datasets','["00000000-0000-0000-0000-000000000052"]'::jsonb,
        'schema_digest',repeat('a',64),'pipeline_document_digest',repeat('b',64),
        'schema','{"type":"struct","fields":[]}'::jsonb))));
DELETE FROM ca_studio.object_share WHERE object_type='DATASET' AND object_id='00000000-0000-0000-0000-000000000052';
INSERT INTO ca_studio.object_share(object_type,object_id,principal_type,principal_id,access_role)
VALUES ('CHART','00000000-0000-0000-0000-0000000000f3','USER','00000000-0000-0000-0000-000000000002','VIEWER'),
    ('PIPELINE','00000000-0000-0000-0000-0000000000f4','USER','00000000-0000-0000-0000-000000000002','VIEWER');

CREATE FUNCTION public.test_imported_chart_parquet(actor uuid,chart uuid,tamper boolean DEFAULT false)
RETURNS jsonb LANGUAGE plpgsql AS $test$
DECLARE
    epoch bigint := extract(epoch FROM clock_timestamp())::bigint;
    nonce uuid := gen_random_uuid();
    sig text;
BEGIN
    sig := encode(public.hmac(convert_to('studio-imported-chart-parquet-v1|'||actor||'|'||
        coalesce(chart::text,'*')||'|'||epoch||'|'||nonce,'UTF8'),convert_to(repeat('x',32),'UTF8'),'sha256'),'hex');
    RETURN ca_studio.c1_imported_chart_parquet(actor,chart,epoch,nonce,CASE WHEN tamper THEN repeat('0',64) ELSE sig END);
END
$test$;

SET SESSION AUTHORIZATION coreanalytics_app;
DO $test$
DECLARE
    owner_id uuid := '00000000-0000-0000-0000-000000000001';
    shared_user uuid := '00000000-0000-0000-0000-000000000002';
    chart uuid := '00000000-0000-0000-0000-0000000000f3';
BEGIN
    ASSERT public.test_imported_chart_parquet(owner_id,chart,true)->>'success'='false';
    ASSERT public.test_imported_chart_parquet(shared_user,chart)->>'code'='CHART_IMPORTED_ACCESS_DENIED';
    ASSERT public.test_imported_chart_parquet(owner_id,NULL)->'data'
        @> '[{"chart_id":"00000000-0000-0000-0000-0000000000f3","version":1}]';
    ASSERT public.test_imported_chart_parquet(owner_id,chart)#>>'{data,0,artifact,version}'='2';
    ASSERT NOT (public.test_imported_chart_parquet(owner_id,NULL)#>'{data,0}' ? 'artifact');
    ASSERT NOT (public.test_pipeline_outputs(owner_id,NULL)->'data')
        @> '[{"output_version_id":"00000000-0000-0000-0000-0000000000f5"}]';
END
$test$;
RESET SESSION AUTHORIZATION;
INSERT INTO ca_studio.object_document(object_type,object_id,version,document)
VALUES ('PIPELINE','00000000-0000-0000-0000-0000000000f4',4,'{"source":"BEAM"}');
UPDATE ca_studio.beam_verified_object
SET source_payload=jsonb_set(source_payload,'{pinned_revisions,2}',
    '{"graph":{"outputs":[{"id":"output","name":"Historical output"}]}}'::jsonb)
WHERE object_type='PIPELINE' AND object_id='00000000-0000-0000-0000-0000000000f4';
UPDATE ca_studio.beam_verified_object
SET source_payload=jsonb_set(source_payload,'{parquet,reference}',source_payload#>'{parquet,reference}'
    || '{"node_id":"output","row_count":3}'::jsonb)
WHERE object_type='CHART' AND object_id='00000000-0000-0000-0000-0000000000f3';
INSERT INTO ca_studio.object_document(object_type,object_id,version,document)
SELECT 'PIPELINE',object_id,2,jsonb_build_object(
    'source','POSTGRES_NATIVE','beam_source_version',2,'definition',source_payload#>'{pinned_revisions,2}')
FROM ca_studio.beam_verified_object
WHERE object_type='PIPELINE' AND object_id='00000000-0000-0000-0000-0000000000f4';
INSERT INTO ca_studio.object_document(object_type,object_id,version,document)
VALUES ('DATASET','00000000-0000-0000-0000-000000000052',2,'{"source":"POSTGRES_NATIVE","beam_source_version":1}');
UPDATE ca_studio.dataset_source_binding SET source_document_version=2,access_mode='DIRECT'
WHERE dataset_id='00000000-0000-0000-0000-000000000052';
UPDATE ca_studio.object_catalog SET object_status='NATIVE_DIRECT_DATASET',current_version=2
WHERE object_type='DATASET' AND object_id='00000000-0000-0000-0000-000000000052';
UPDATE ca_studio.object_catalog SET object_status='NATIVE_DRAFT',current_version=5
WHERE object_type='PIPELINE' AND object_id='00000000-0000-0000-0000-0000000000f4';
SET SESSION AUTHORIZATION coreanalytics_app;
DO $historical$
DECLARE
    owner_id uuid := '00000000-0000-0000-0000-000000000001';
    shared_user uuid := '00000000-0000-0000-0000-000000000002';
    output_id uuid := '00000000-0000-0000-0000-0000000000f5';
BEGIN
    ASSERT NOT has_table_privilege('coreanalytics_app','ca_studio.beam_parquet_handoff_source','SELECT');
    ASSERT NOT has_function_privilege('coreanalytics_app',
        'ca_studio.c1_native_pipeline_worker_outputs(uuid,uuid,bigint,uuid,text)','EXECUTE');
    ASSERT public.test_pipeline_outputs(owner_id,output_id)#>>'{data,0,row_count}'='3';
    ASSERT public.test_pipeline_outputs(owner_id,output_id)#>>'{data,0,version}'='2';
    ASSERT public.test_pipeline_outputs(owner_id,NULL)->'data'
        @> '[{"output_version_id":"00000000-0000-0000-0000-0000000000f5","output_name":"Historical output"}]';
    ASSERT public.test_pipeline_outputs(shared_user,output_id)->>'code'='PIPELINE_OUTPUT_ACCESS_DENIED';
END
$historical$;
RESET SESSION AUTHORIZATION;
INSERT INTO ca_studio.row_access_policy(dataset_id,version,policy,enabled)
VALUES ('00000000-0000-0000-0000-000000000052',1,'{}',true)
ON CONFLICT (dataset_id) DO UPDATE SET enabled=true;
SET SESSION AUTHORIZATION coreanalytics_app;
DO $test$
BEGIN
    ASSERT public.test_imported_chart_parquet('00000000-0000-0000-0000-000000000001',
        '00000000-0000-0000-0000-0000000000f3')->>'code'='CHART_IMPORTED_ACCESS_DENIED';
    ASSERT public.test_pipeline_outputs('00000000-0000-0000-0000-000000000001',
        '00000000-0000-0000-0000-0000000000f5')->>'code'='PIPELINE_OUTPUT_ACCESS_DENIED';
END
$test$;
RESET SESSION AUTHORIZATION;
ROLLBACK;
