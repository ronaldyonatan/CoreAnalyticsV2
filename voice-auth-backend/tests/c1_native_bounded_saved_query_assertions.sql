BEGIN;
INSERT INTO ca_studio.object_catalog(object_type,object_id,object_name,object_status,current_version)
VALUES ('DATASET','00000000-0000-0000-0000-0000000000f7','Imported bounded query','SHADOW_CATALOG_ONLY',1);
INSERT INTO ca_studio.object_owner(object_type,object_id,owner_user_id)
VALUES ('DATASET','00000000-0000-0000-0000-0000000000f7','00000000-0000-0000-0000-000000000001');
INSERT INTO ca_studio.object_document(object_type,object_id,version,document)
VALUES ('DATASET','00000000-0000-0000-0000-0000000000f7',1,
    '{"source":"BEAM","definition_state":"CATALOG_SNAPSHOT_NOT_FULL_DEFINITION","definition":{
      "dataset_id":"00000000-0000-0000-0000-0000000000f7","connection_id":"00000000-0000-0000-0000-000000000060",
      "access_mode":"STORED","source_schema":"__coreanalytics_query__","source_name":"00000000-0000-0000-0000-0000000000f7","source_type":"VIEW"}}');
UPDATE ca_studio.connection_metadata SET is_active=true,credential_state='READY',connector_type='postgresql'
WHERE connection_id='00000000-0000-0000-0000-000000000060';
INSERT INTO ca_studio.dataset_source_binding(dataset_id,source_document_version,connection_id,access_mode,source_kind)
VALUES ('00000000-0000-0000-0000-0000000000f7',1,'00000000-0000-0000-0000-000000000060','STORED','QUERY');
INSERT INTO ca_studio.dataset_query_definition(dataset_id,dialect,query_text)
VALUES ('00000000-0000-0000-0000-0000000000f7','postgresql','SELECT * FROM fixture LIMIT 3');
INSERT INTO ca_studio.beam_verified_object(object_type,object_id,catalog_version,source_payload)
SELECT 'DATASET',dataset_id,1,jsonb_build_object(
    'access','{"owner":"00000000-0000-0000-0000-000000000001","shares":[]}'::jsonb,
    'pdp','{"active":false}'::jsonb,'query_text_digest',encode(public.digest(convert_to(query_text,'UTF8'),'sha256'),'hex'),
    'bounded_query','{"dialect":"postgresql","catalog":null,"schema":null,"table":"fixture","row_limit":3}'::jsonb)
FROM ca_studio.dataset_query_definition WHERE dataset_id='00000000-0000-0000-0000-0000000000f7';

DO $test$
DECLARE dataset uuid := '00000000-0000-0000-0000-0000000000f7';
        actor uuid := '00000000-0000-0000-0000-000000000001';
        run uuid := gen_random_uuid();
        worker uuid := gen_random_uuid();
        generation bigint;
        planned jsonb;
        manifest jsonb;
BEGIN
    ASSERT ca_studio.c1_stage_beam_native_candidates()=1;
    ASSERT ca_studio.c1_stage_beam_native_candidates()=0;
    SELECT revisions->'2' INTO STRICT planned FROM ca_studio.beam_native_candidate WHERE object_id=dataset;
    ASSERT planned#>>'{bounded_query,row_limit}'='3';
    ASSERT NOT (planned ? 'query_text');
    ASSERT NOT has_table_privilege('coreanalytics_app','ca_studio.dataset_query_definition','SELECT');
    ASSERT NOT has_table_privilege('coreanalytics_pipeline_worker','ca_studio.dataset_query_definition','SELECT');
    ASSERT ca_studio.c1_pipeline_input_context(actor,dataset,true) IS NULL;
    INSERT INTO ca_studio.object_document(object_type,object_id,version,document) VALUES('DATASET',dataset,2,planned);
    UPDATE ca_studio.dataset_source_binding SET source_document_version=2 WHERE dataset_id=dataset;
    UPDATE ca_studio.object_catalog SET current_version=2,object_status='NATIVE_STORED_DATASET'
        WHERE object_type='DATASET' AND object_id=dataset;
    ASSERT ca_studio.c1_pipeline_input_context(actor,dataset,false) IS NULL;
    ASSERT ca_studio.c1_pipeline_input_context(actor,dataset,true)#>>'{bounded_query,row_limit}'='3';
    ASSERT ca_studio.c1_pipeline_input_context('00000000-0000-0000-0000-000000000002',dataset,true) IS NULL;
    INSERT INTO ca_studio.job_run(run_id,object_type,object_id,requested_by,run_status,pipeline_version,submitted_at)
    VALUES(run,'DATASET',dataset,actor,'QUEUED',2,'1999-01-01');
    SELECT j.lease_generation INTO STRICT generation FROM ca_studio.c1_pipeline_claim(worker,60,true) j WHERE j.run_id=run;
    ASSERT ca_studio.c1_pipeline_direct_source(run,worker,generation,dataset)#>>'{data,bounded_query,row_limit}'='3';
    UPDATE ca_studio.dataset_query_definition SET query_text='SELECT * FROM fixture LIMIT 4' WHERE dataset_id=dataset;
    ASSERT ca_studio.c1_pipeline_input_context(actor,dataset,true) IS NULL;
    manifest := jsonb_build_object('outputs',jsonb_build_array(jsonb_build_object(
        'id','output','name','Imported bounded query','path',run||'/output-0','row_count',1,
        'schema','{"type":"struct","fields":[]}'::jsonb)));
    ASSERT ca_studio.c1_pipeline_complete(run,worker,generation,'SUCCEEDED',manifest,NULL)='FAILED';
    ASSERT NOT EXISTS (SELECT 1 FROM ca_studio.pipeline_output WHERE run_id=run);
    UPDATE ca_studio.dataset_query_definition SET query_text='SELECT * FROM fixture LIMIT 3' WHERE dataset_id=dataset;
    INSERT INTO ca_studio.row_access_policy(dataset_id,version,policy,enabled) VALUES(dataset,1,'{}',true);
    ASSERT ca_studio.c1_pipeline_input_context(actor,dataset,true) IS NULL;
END
$test$;
ROLLBACK;
