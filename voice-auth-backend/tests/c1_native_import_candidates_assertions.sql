BEGIN;
INSERT INTO ca_studio.object_catalog(object_type,object_id,object_name,object_status,current_version)
VALUES ('DATASET','00000000-0000-0000-0000-0000000000f0','Imported Stored','SHADOW_CATALOG_ONLY',1),
    ('PIPELINE','00000000-0000-0000-0000-0000000000f1','Imported pipeline','SHADOW_CATALOG_ONLY',4);
INSERT INTO ca_studio.object_owner(object_type,object_id,owner_user_id)
VALUES ('DATASET','00000000-0000-0000-0000-0000000000f0','00000000-0000-0000-0000-000000000001'),
    ('PIPELINE','00000000-0000-0000-0000-0000000000f1','00000000-0000-0000-0000-000000000001');
INSERT INTO ca_studio.object_share(object_type,object_id,principal_type,principal_id,access_role)
VALUES ('DATASET','00000000-0000-0000-0000-0000000000f0','USER','00000000-0000-0000-0000-000000000002','VIEWER');
INSERT INTO ca_studio.object_document(object_type,object_id,version,document)
VALUES ('DATASET','00000000-0000-0000-0000-0000000000f0',1,
    '{"source":"BEAM","definition_state":"CATALOG_SNAPSHOT_NOT_FULL_DEFINITION","definition":{
      "dataset_id":"00000000-0000-0000-0000-0000000000f0","connection_id":"00000000-0000-0000-0000-000000000060",
      "access_mode":"STORED","source_schema":"public","source_name":"fixture","source_type":"BASE TABLE"}}'),
    ('PIPELINE','00000000-0000-0000-0000-0000000000f1',4,
    '{"source":"BEAM","definition_state":"CURRENT_DEFINITION_NOT_HISTORY","definition":{"nodes":[],"edges":[],"graph":null}}');
INSERT INTO ca_studio.dataset_source_binding(dataset_id,source_document_version,connection_id,
    access_mode,source_kind,source_schema,source_name,source_type)
VALUES ('00000000-0000-0000-0000-0000000000f0',1,'00000000-0000-0000-0000-000000000060','STORED','RELATION','public','fixture','BASE TABLE');
INSERT INTO ca_studio.beam_verified_object(object_type,object_id,catalog_version,source_payload)
VALUES ('DATASET','00000000-0000-0000-0000-0000000000f0',1,
    '{"access":{"owner":"00000000-0000-0000-0000-000000000001","shares":[["USER","00000000-0000-0000-0000-000000000002","VIEWER"]]},
      "pdp":{"active":false},"description":"Verified description"}'),
    ('DATASET','00000000-0000-0000-0000-000000000052',1,
    '{"access":{"owner":"00000000-0000-0000-0000-000000000001","shares":[]},"query_definition_verified":true}'),
    ('PIPELINE','00000000-0000-0000-0000-0000000000f1',4,
    '{"access":{"owner":"00000000-0000-0000-0000-000000000001","shares":[]},"source_version":4,"native_graph":"DRAFT",
      "pinned_revisions":{"2":{"nodes":[],"edges":[],"graph":{"sources":[]}},"3":{"nodes":[],"edges":[],"graph":{"sources":[]}}},
      "supported_pinned_versions":["2"]}');
DO $test$
DECLARE dataset uuid := '00000000-0000-0000-0000-0000000000f0';
        pipeline uuid := '00000000-0000-0000-0000-0000000000f1';
        stored jsonb;
        pipeline_revisions jsonb;
BEGIN
    ASSERT ca_studio.c1_stage_beam_native_candidates()=2;
    ASSERT ca_studio.c1_stage_beam_native_candidates()=0;
    ASSERT NOT has_function_privilege('coreanalytics_app','ca_studio.c1_stage_beam_native_candidates()','EXECUTE');
    ASSERT NOT has_table_privilege('coreanalytics_app','ca_studio.beam_native_candidate','SELECT');
    ASSERT NOT has_table_privilege('coreanalytics_pipeline_worker','ca_studio.beam_native_candidate_source','SELECT');
    ASSERT NOT EXISTS (SELECT 1 FROM ca_studio.beam_native_candidate WHERE object_id='00000000-0000-0000-0000-000000000052');
    SELECT revisions->'2' INTO STRICT stored FROM ca_studio.beam_native_candidate WHERE object_id=dataset;
    ASSERT stored->>'description'='Verified description';
    ASSERT stored#>>'{definition,graph,sources,0,dataset_id}'=dataset::text;
    ASSERT stored#>>'{definition,graph,outputs,0,name}'='Imported Stored';
    SELECT revisions INTO STRICT pipeline_revisions FROM ca_studio.beam_native_candidate WHERE object_id=pipeline;
    ASSERT pipeline_revisions#>>'{5,definition_state}'='NATIVE_DRAFT';
    ASSERT pipeline_revisions#>>'{2,definition_state}'='NATIVE_EXECUTABLE';
    ASSERT pipeline_revisions#>>'{3,definition_state}'='NATIVE_DRAFT';
    ASSERT (SELECT current_version=1 AND object_status='SHADOW_CATALOG_ONLY'
            FROM ca_studio.object_catalog WHERE object_type='DATASET' AND object_id=dataset);
    ASSERT NOT EXISTS (SELECT 1 FROM ca_studio.job_run WHERE object_id IN (dataset,pipeline));
    ASSERT NOT EXISTS (SELECT 1 FROM ca_studio.object_document WHERE object_id=dataset AND version=2);
    ASSERT (SELECT count(*)=2 FROM ca_studio.beam_native_cutover_candidate
            WHERE object_id IN (dataset,pipeline));
    INSERT INTO ca_studio.object_document(object_type,object_id,version,document) VALUES('PIPELINE',pipeline,2,'{}');
    ASSERT NOT EXISTS (SELECT 1 FROM ca_studio.beam_native_cutover_candidate WHERE object_id=pipeline);
    DELETE FROM ca_studio.object_document WHERE object_type='PIPELINE' AND object_id=pipeline AND version=2;
    UPDATE ca_studio.object_share SET access_role='EDITOR' WHERE object_type='DATASET' AND object_id=dataset;
    ASSERT NOT EXISTS (SELECT 1 FROM ca_studio.beam_native_candidate_source WHERE object_id=dataset);
    ASSERT NOT EXISTS (SELECT 1 FROM ca_studio.beam_native_cutover_candidate WHERE object_id=dataset);
    ASSERT ca_studio.c1_stage_beam_native_candidates()=0;
    UPDATE ca_studio.beam_verified_object SET source_payload=source_payload-'access'
        WHERE object_type='DATASET' AND object_id=dataset;
    ASSERT ca_studio.c1_stage_beam_native_candidates()=1;
    ASSERT NOT (SELECT access_reverified FROM ca_studio.beam_native_candidate WHERE object_id=dataset);
END
$test$;

DO $handoff$
DECLARE dataset uuid := '00000000-0000-0000-0000-0000000000f0';
        pipeline uuid := '00000000-0000-0000-0000-0000000000f1';
        original_access jsonb := '{"owner":"00000000-0000-0000-0000-000000000001","shares":[]}';
        schedule_plan jsonb;
        candidate_schedule uuid;
        pinned integer;
BEGIN
    ASSERT NOT has_table_privilege('coreanalytics_app','ca_studio.beam_native_schedule_candidate','SELECT');
    ASSERT NOT has_table_privilege('coreanalytics_pipeline_worker','ca_studio.beam_native_cutover_candidate','SELECT');
    UPDATE ca_studio.beam_verified_object
    SET source_payload=source_payload || '{"native_graph":"SUPPORTED_GRAPH"}'
    WHERE object_type='PIPELINE' AND object_id=pipeline;
    ASSERT ca_studio.c1_stage_beam_native_candidates()=1;

    FOREACH pinned IN ARRAY ARRAY[2,3,4] LOOP
        candidate_schedule := gen_random_uuid();
        schedule_plan := jsonb_build_object('schedule_id',candidate_schedule,'target_type','PIPELINE',
            'target_id',pipeline,'pipeline_version',pinned,'enabled',false);
        INSERT INTO ca_studio.object_catalog(object_type,object_id,object_name,object_status)
        VALUES('SCHEDULE',candidate_schedule,'Imported schedule','SHADOW_CATALOG_ONLY');
        INSERT INTO ca_studio.object_owner(object_type,object_id,owner_user_id)
        VALUES('SCHEDULE',candidate_schedule,(original_access->>'owner')::uuid);
        INSERT INTO ca_studio.scheduler_state(schedule_id,target_type,target_id,schedule_definition)
        VALUES(candidate_schedule,'PIPELINE',pipeline,schedule_plan);
        INSERT INTO ca_studio.beam_verified_object(object_type,object_id,catalog_version,source_payload)
        VALUES('SCHEDULE',candidate_schedule,1,jsonb_build_object('access',original_access,'definition',schedule_plan,
            'source_enabled',pinned=2));
        IF pinned=2 THEN
            BEGIN
                UPDATE ca_studio.scheduler_state SET enabled=true,next_fire_at=now()
                WHERE schedule_id=candidate_schedule;
                RAISE EXCEPTION 'Expected imported schedule handoff guard';
            EXCEPTION WHEN SQLSTATE 'P7S01' THEN NULL;
            END;
            UPDATE ca_studio.beam_verified_object SET source_payload=jsonb_set(source_payload,'{source_enabled}','false')
            WHERE object_type='SCHEDULE' AND object_id=candidate_schedule;
            UPDATE ca_studio.scheduler_state SET enabled=true,next_fire_at=now() WHERE schedule_id=candidate_schedule;
            UPDATE ca_studio.beam_verified_object SET source_payload=jsonb_set(source_payload,'{source_enabled}','true')
            WHERE object_type='SCHEDULE' AND object_id=candidate_schedule;
            BEGIN
                UPDATE ca_studio.scheduler_state SET next_fire_at=now()+interval '5 minutes'
                WHERE schedule_id=candidate_schedule;
                RAISE EXCEPTION 'Expected dispatch handoff guard';
            EXCEPTION WHEN SQLSTATE 'P7S01' THEN NULL;
            END;
            UPDATE ca_studio.scheduler_state SET enabled=false,next_fire_at=NULL WHERE schedule_id=candidate_schedule;
        END IF;
    END LOOP;
    ASSERT (SELECT count(*)=2 FROM ca_studio.beam_native_schedule_candidate
            WHERE native_definition->>'target_id'=pipeline::text);
    ASSERT (SELECT native_definition->>'pipeline_version'='2' FROM ca_studio.beam_native_schedule_candidate
            WHERE native_definition->>'target_id'=pipeline::text AND beam_checkpoint_enabled);
    ASSERT (SELECT native_definition->>'pipeline_version'='5' FROM ca_studio.beam_native_schedule_candidate
            WHERE native_definition->>'target_id'=pipeline::text AND NOT beam_checkpoint_enabled);

    -- Simulate the pointer changes in a subtransaction. Even a successfully
    -- staged graph must not resume a schedule whose BEAM handoff is pending.
    BEGIN
        INSERT INTO ca_studio.object_document(object_type,object_id,version,document)
        SELECT candidate.object_type,candidate.object_id,revision.version::integer,revision.document
        FROM ca_studio.beam_native_cutover_candidate candidate
        CROSS JOIN LATERAL jsonb_each(candidate.revisions) revision(version,document)
        WHERE candidate.object_type='PIPELINE' AND candidate.object_id=pipeline;

        WITH prepared AS MATERIALIZED (
            SELECT * FROM ca_studio.beam_native_schedule_candidate
            WHERE native_definition->>'target_id'=pipeline::text AND NOT beam_checkpoint_enabled
        ), revisions AS (
            INSERT INTO ca_studio.object_document(object_type,object_id,version,document)
            SELECT 'SCHEDULE',object_id,current_version+1,jsonb_build_object(
                'source','POSTGRES_NATIVE','definition_state','NATIVE_SCHEDULE_DRAFT','definition',native_definition)
            FROM prepared RETURNING object_id,version
        ), states AS (
            UPDATE ca_studio.scheduler_state state SET schedule_definition=prepared.native_definition
            FROM prepared WHERE state.schedule_id=prepared.object_id RETURNING state.schedule_id
        )
        UPDATE ca_studio.object_catalog catalog SET object_status='NATIVE_SCHEDULE',current_version=revisions.version
        FROM revisions JOIN states ON revisions.object_id=states.schedule_id
        WHERE catalog.object_type='SCHEDULE' AND catalog.object_id=revisions.object_id;
        UPDATE ca_studio.object_catalog SET object_status='NATIVE_DRAFT',current_version=5
        WHERE object_type='PIPELINE' AND object_id=pipeline;

        ASSERT (SELECT count(*)=1 FROM ca_studio.object_catalog catalog
                JOIN ca_studio.scheduler_state state ON state.schedule_id=catalog.object_id
                WHERE catalog.object_status='NATIVE_SCHEDULE' AND state.target_id=pipeline
                  AND NOT state.enabled AND state.next_fire_at IS NULL);
        ASSERT (SELECT document->>'source'='BEAM' FROM ca_studio.object_document
                WHERE object_type='PIPELINE' AND object_id=pipeline AND version=4);
        ASSERT NOT EXISTS (SELECT 1 FROM ca_studio.job_run WHERE object_id IN (dataset,pipeline));
        RAISE SQLSTATE 'P0880';
    EXCEPTION WHEN SQLSTATE 'P0880' THEN
        NULL;
    END;
    ASSERT (SELECT object_status='SHADOW_CATALOG_ONLY' AND current_version=4
            FROM ca_studio.object_catalog WHERE object_type='PIPELINE' AND object_id=pipeline);
    ASSERT (SELECT count(*)=2 FROM ca_studio.beam_native_schedule_candidate
            WHERE native_definition->>'target_id'=pipeline::text);
    ASSERT NOT EXISTS (SELECT 1 FROM ca_studio.object_document WHERE object_id=pipeline AND version=5);
END
$handoff$;
ROLLBACK;

-- Rehearse the prepared STORED document through the existing signed gateway
-- and leased worker in the disposable cluster. The fixture is rolled back.
BEGIN;
INSERT INTO ca_studio.object_catalog(object_type,object_id,object_name,object_status,current_version)
VALUES ('DATASET','00000000-0000-0000-0000-0000000000f2','Rehearsal Stored','SHADOW_CATALOG_ONLY',1);
INSERT INTO ca_studio.object_owner(object_type,object_id,owner_user_id)
VALUES ('DATASET','00000000-0000-0000-0000-0000000000f2','00000000-0000-0000-0000-000000000001');
INSERT INTO ca_studio.object_document(object_type,object_id,version,document)
VALUES ('DATASET','00000000-0000-0000-0000-0000000000f2',1,
    '{"source":"BEAM","definition_state":"CATALOG_SNAPSHOT_NOT_FULL_DEFINITION","definition":{
      "dataset_id":"00000000-0000-0000-0000-0000000000f2","connection_id":"00000000-0000-0000-0000-000000000060",
      "access_mode":"STORED","source_schema":"public","source_name":"fixture","source_type":"BASE TABLE"}}');
INSERT INTO ca_studio.dataset_source_binding(dataset_id,source_document_version,connection_id,
    access_mode,source_kind,source_schema,source_name,source_type)
VALUES ('00000000-0000-0000-0000-0000000000f2',1,'00000000-0000-0000-0000-000000000060','STORED','RELATION','public','fixture','BASE TABLE');
INSERT INTO ca_studio.beam_verified_object(object_type,object_id,catalog_version,source_payload)
VALUES ('DATASET','00000000-0000-0000-0000-0000000000f2',1,
    '{"access":{"owner":"00000000-0000-0000-0000-000000000001","shares":[]},"pdp":{"active":false}}');
UPDATE ca_studio.beam_verified_object proof SET source_payload=source_payload || jsonb_build_object(
    'stored_snapshot',jsonb_build_object('status','PARQUET_MANIFEST_VERIFIED','reference',jsonb_build_object(
        'run_id','00000000-0000-0000-0000-0000000000f4','node_id','output','row_count',7,
        'connection_id',connection.object_id,'connection_version',connection.current_version,
        'finished_at','2026-01-01T00:00:00Z','schema','{"type":"struct","fields":[]}'::jsonb)))
FROM ca_studio.object_catalog connection
WHERE proof.object_type='DATASET' AND proof.object_id='00000000-0000-0000-0000-0000000000f2'
    AND connection.object_type='CONNECTION' AND connection.object_id='00000000-0000-0000-0000-000000000060';
SELECT ca_studio.c1_stage_beam_native_candidates();
UPDATE ca_studio.connection_metadata SET is_active=true,credential_state='READY'
WHERE connection_id='00000000-0000-0000-0000-000000000060';

SET SESSION AUTHORIZATION coreanalytics_app;
DO $test$
BEGIN
    ASSERT public.test_stored_dataset('00000000-0000-0000-0000-000000000001',
        '00000000-0000-0000-0000-0000000000f2','{"action":"SNAPSHOT"}')->>'code'='NATIVE_DATASET_ACCESS_DENIED';
END
$test$;
RESET SESSION AUTHORIZATION;

INSERT INTO ca_studio.object_document(object_type,object_id,version,document)
SELECT object_type,object_id,version::integer,revision FROM ca_studio.beam_native_candidate
CROSS JOIN LATERAL jsonb_each(revisions) AS staged(version,revision)
WHERE object_id='00000000-0000-0000-0000-0000000000f2' AND access_reverified;
UPDATE ca_studio.dataset_source_binding SET source_document_version=2 WHERE dataset_id='00000000-0000-0000-0000-0000000000f2';
UPDATE ca_studio.object_catalog SET object_status='NATIVE_STORED_DATASET',current_version=2
WHERE object_type='DATASET' AND object_id='00000000-0000-0000-0000-0000000000f2';

SET SESSION AUTHORIZATION coreanalytics_app;
DO $test$
DECLARE actor uuid := '00000000-0000-0000-0000-000000000001';
        dataset uuid := '00000000-0000-0000-0000-0000000000f2';
        run jsonb;
BEGIN
    ASSERT NOT has_table_privilege('coreanalytics_app','ca_studio.beam_stored_snapshot_source','SELECT');
    ASSERT public.test_stored_dataset(actor,dataset,'{"action":"SNAPSHOT"}')#>>'{data,row_count}'='7';
    run := public.test_stored_dataset(actor,dataset,jsonb_build_object('action','REFRESH','request_id',gen_random_uuid()));
    ASSERT run#>>'{data,run_status}'='QUEUED',run::text;
    ASSERT public.test_stored_dataset(actor,NULL,'{"action":"LIST"}')->'data'
        @> '[{"dataset_id":"00000000-0000-0000-0000-0000000000f2","origin_type":"NATIVE_STORED","refresh_status":"QUEUED"}]';
END
$test$;
RESET SESSION AUTHORIZATION;

DO $test$
DECLARE dataset uuid := '00000000-0000-0000-0000-0000000000f2';
        worker uuid := gen_random_uuid();
        run uuid;
        lease bigint;
        output jsonb;
BEGIN
    SELECT run_id INTO STRICT run FROM ca_studio.job_run WHERE object_type='DATASET' AND object_id=dataset;
    UPDATE ca_studio.job_run SET submitted_at='1999-01-01' WHERE run_id=run;
    SELECT j.lease_generation INTO STRICT lease FROM ca_studio.c1_pipeline_claim(worker,60,true) j WHERE j.run_id=run;
    ASSERT ca_studio.c1_pipeline_leased_document(run,worker,lease)#>>'{graph,sources,0,dataset_id}'=dataset::text;
    ASSERT ca_studio.c1_pipeline_direct_source(run,worker,lease,dataset)#>>'{data,dataset_version}'='2';
    output := jsonb_build_object('outputs',jsonb_build_array(jsonb_build_object(
        'id','output','name','Rehearsal Stored','path',run||'/output-0','row_count',0,
        'schema','{"type":"struct","fields":[]}'::jsonb)));
    ASSERT ca_studio.c1_pipeline_complete(run,worker,lease,'SUCCEEDED',output,NULL)='SUCCEEDED';
    ASSERT ca_studio.c1_native_stored_snapshot(dataset)->>'run_id'=run::text;
    UPDATE ca_studio.object_catalog SET current_version=current_version+1 WHERE object_type='CONNECTION'
        AND object_id='00000000-0000-0000-0000-000000000060';
    ASSERT ca_studio.c1_native_stored_snapshot(dataset) IS NULL;
    ASSERT (SELECT document->>'source' FROM ca_studio.object_document WHERE object_type='DATASET'
            AND object_id=dataset AND version=1)='BEAM';
END
$test$;
ROLLBACK;
