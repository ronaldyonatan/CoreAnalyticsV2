-- Use the existing leased Parquet worker for native table/view ingestion jobs.
CREATE UNIQUE INDEX c1_native_stored_active_ingest ON ca_studio.job_run(object_id)
WHERE object_type='DATASET' AND pipeline_version IS NOT NULL AND run_status IN ('QUEUED','RUNNING');

CREATE OR REPLACE FUNCTION ca_studio.c1_pipeline_input_context(p_actor uuid,p_dataset uuid,p_ingest boolean)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $input$
DECLARE
    source record;
    rule ca_studio.row_access_policy%ROWTYPE;
    restriction jsonb := '{"protected":false}';
    values_for_actor jsonb;
    signing_key bytea;
    token text;
BEGIN
    SELECT dataset.current_version AS dataset_version,connection_object.current_version AS connection_version,
           binding.connection_id,binding.source_schema,binding.source_name,binding.source_type,
           connection.connector_type,vault.nonce
    INTO source
    FROM ca_studio.object_catalog dataset
    JOIN ca_studio.dataset_source_binding binding ON binding.dataset_id=dataset.object_id
        AND binding.source_document_version=dataset.current_version
    JOIN ca_studio.object_owner dataset_owner ON dataset_owner.object_type='DATASET' AND dataset_owner.object_id=dataset.object_id
    JOIN ca_studio.connection_metadata connection ON connection.connection_id=binding.connection_id
    JOIN ca_studio.object_catalog connection_object ON connection_object.object_type='CONNECTION'
        AND connection_object.object_id=connection.connection_id
    JOIN ca_studio.object_owner connection_owner ON connection_owner.object_type='CONNECTION'
        AND connection_owner.object_id=connection.connection_id
    JOIN ca_studio.connection_vault vault ON vault.connection_id=connection.connection_id AND vault.key_version=2
    JOIN ca_identity.user_account actor ON actor.user_id=p_actor AND actor.is_active AND NOT actor.is_locked
    WHERE dataset.object_type='DATASET' AND dataset.object_id=p_dataset AND dataset.object_status=CASE WHEN p_ingest THEN 'NATIVE_STORED_DATASET' ELSE 'NATIVE_DIRECT_DATASET' END
        AND binding.access_mode=CASE WHEN p_ingest THEN 'STORED' ELSE 'DIRECT' END AND binding.source_kind='RELATION'
        AND connection.connector_type IN ('sqlserver','postgresql') AND connection.is_active
        AND connection.credential_state='READY'
        AND EXISTS (SELECT 1 FROM ca_identity.user_group_member gm
            JOIN ca_identity.user_group g ON g.group_id=gm.group_id AND g.is_active
            JOIN ca_identity.group_menu_access ma ON ma.group_id=g.group_id AND ma.can_view
            JOIN ca_identity.menu mn ON mn.menu_id=ma.menu_id AND mn.is_active
            WHERE gm.user_id=p_actor AND mn.menu_code='DATA_STUDIO')
        AND ((dataset_owner.owner_user_id=p_actor AND connection_owner.owner_user_id=p_actor)
          OR EXISTS (SELECT 1 FROM ca_identity.user_group_member gm
            JOIN ca_identity.user_group g ON g.group_id=gm.group_id AND g.is_active
            JOIN ca_studio.object_admin_group ag ON ag.group_id=g.group_id WHERE gm.user_id=p_actor));
    IF NOT FOUND THEN RETURN NULL; END IF;

    SELECT * INTO rule FROM ca_studio.row_access_policy WHERE dataset_id=p_dataset;
    IF p_ingest AND rule.enabled THEN RETURN NULL; END IF;
    IF rule.enabled THEN
        IF rule.policy->>'format' IS DISTINCT FROM 'NATIVE_DIRECT_V1'
           OR coalesce(length(rule.policy->>'column'),0) NOT BETWEEN 1 AND 128
           OR jsonb_typeof(rule.policy->'grants') IS DISTINCT FROM 'array' THEN RETURN NULL; END IF;
        SELECT coalesce(jsonb_agg(DISTINCT allowed.item ORDER BY allowed.item),'[]'::jsonb) INTO values_for_actor
        FROM jsonb_array_elements(rule.policy->'grants') AS grant_item
        CROSS JOIN LATERAL jsonb_array_elements(grant_item->'values') AS allowed(item)
        WHERE (grant_item->>'principal_type'='USER' AND (grant_item->>'principal_id')::uuid=p_actor)
            OR (grant_item->>'principal_type'='GROUP' AND EXISTS (
                SELECT 1 FROM ca_identity.user_group_member m
                JOIN ca_identity.user_group g ON g.group_id=m.group_id AND g.is_active
                WHERE m.user_id=p_actor AND m.group_id=(grant_item->>'principal_id')::uuid));
        restriction := jsonb_build_object('protected',true,'column',rule.policy->>'column','values',values_for_actor);
    END IF;
    SELECT secret INTO signing_key FROM ca_studio_preview.signing_secret WHERE singleton=1;
    IF signing_key IS NULL THEN RETURN NULL; END IF;
    token := encode(public.hmac(convert_to(jsonb_build_array(CASE WHEN p_ingest THEN 'stored-source-v1' ELSE 'pipeline-source-v1' END,p_actor,p_dataset,
        source.dataset_version,source.connection_id,source.connection_version,encode(source.nonce,'hex'),
        CASE WHEN rule.enabled THEN rule.version ELSE 0 END,restriction)::text,'UTF8'),signing_key,'sha256'),'hex');
    RETURN jsonb_build_object(
        'object_status',CASE WHEN p_ingest THEN 'NATIVE_STORED_DATASET' ELSE 'NATIVE_DIRECT_DATASET' END,'access_mode',CASE WHEN p_ingest THEN 'STORED' ELSE 'DIRECT' END,'source_kind','RELATION',
        'connector_type',source.connector_type,'connection_active',true,'connection_id',source.connection_id,
        'source_schema',source.source_schema,'source_name',source.source_name,'source_type',source.source_type,
        'dataset_version',source.dataset_version,'connection_version',source.connection_version,
        'row_policy_enabled',coalesce(rule.enabled,false),'restriction',restriction,'authorization_token',token);
EXCEPTION WHEN data_exception THEN RETURN NULL;
END
$input$;

REVOKE ALL ON FUNCTION ca_studio.c1_pipeline_input_context(uuid,uuid,boolean) FROM PUBLIC,coreanalytics_app;

CREATE OR REPLACE FUNCTION ca_studio.c1_pipeline_input_context(p_actor uuid,p_dataset uuid)
RETURNS jsonb LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $direct$
    SELECT ca_studio.c1_pipeline_input_context(p_actor,p_dataset,false);
$direct$;

CREATE FUNCTION ca_studio.c1_pipeline_claim(p_worker uuid,p_lease_seconds integer,p_stored boolean)
RETURNS TABLE(run_id uuid,lease_generation bigint,requested_by uuid,object_id uuid,pipeline_version integer)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $claim$
BEGIN
    IF p_worker IS NULL OR p_lease_seconds IS NULL OR p_lease_seconds NOT BETWEEN 5 AND 300 THEN
        RAISE EXCEPTION 'PIPELINE_CLAIM_INVALID';
    END IF;
    RETURN QUERY
    WITH candidate AS (
        SELECT j.run_id FROM ca_studio.job_run j
        WHERE (j.object_type='PIPELINE' OR (p_stored IS TRUE AND j.object_type='DATASET' AND EXISTS (
                SELECT 1 FROM ca_studio.object_catalog c WHERE c.object_type='DATASET'
                  AND c.object_id=j.object_id AND c.object_status='NATIVE_STORED_DATASET'
            ))) AND j.run_status='QUEUED'
            AND NOT j.cancel_requested AND j.pipeline_version IS NOT NULL
        ORDER BY j.submitted_at,j.run_id FOR UPDATE SKIP LOCKED LIMIT 1
    )
    UPDATE ca_studio.job_run j SET run_status='RUNNING',worker_id=p_worker,
        lease_generation=j.lease_generation+1,
        lease_expires_at=clock_timestamp()+make_interval(secs=>p_lease_seconds),
        started_at=coalesce(j.started_at,clock_timestamp())
    FROM candidate c WHERE j.run_id=c.run_id
    RETURNING j.run_id,j.lease_generation,j.requested_by,j.object_id,j.pipeline_version;
END
$claim$;

REVOKE ALL ON FUNCTION ca_studio.c1_pipeline_claim(uuid,integer,boolean) FROM PUBLIC,coreanalytics_app;
GRANT EXECUTE ON FUNCTION ca_studio.c1_pipeline_claim(uuid,integer,boolean) TO coreanalytics_pipeline_worker;

CREATE OR REPLACE FUNCTION ca_studio.c1_pipeline_claim(p_worker uuid,p_lease_seconds integer)
RETURNS TABLE(run_id uuid,lease_generation bigint,requested_by uuid,object_id uuid,pipeline_version integer)
LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $pipeline$
    SELECT * FROM ca_studio.c1_pipeline_claim(p_worker,p_lease_seconds,false);
$pipeline$;

CREATE FUNCTION ca_studio.c1_pipeline_claim_recovery(p_worker uuid,p_lease_seconds integer,p_stored boolean)
RETURNS TABLE(run_id uuid,lease_generation bigint,requested_by uuid,object_id uuid,pipeline_version integer)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $recovery$
BEGIN
    IF p_worker IS NULL OR p_lease_seconds IS NULL OR p_lease_seconds NOT BETWEEN 5 AND 300 THEN
        RAISE EXCEPTION 'PIPELINE_CLAIM_INVALID';
    END IF;
    RETURN QUERY
    WITH candidate AS (
        SELECT j.run_id FROM ca_studio.job_run j
        WHERE (j.object_type='PIPELINE' OR (p_stored IS TRUE AND j.object_type='DATASET' AND EXISTS (
                SELECT 1 FROM ca_studio.object_catalog c WHERE c.object_type='DATASET'
                  AND c.object_id=j.object_id AND c.object_status='NATIVE_STORED_DATASET'
            ))) AND j.run_status='RUNNING'
            AND j.lease_expires_at<=clock_timestamp() AND j.pipeline_version IS NOT NULL
        ORDER BY j.lease_expires_at,j.run_id FOR UPDATE SKIP LOCKED LIMIT 1
    )
    UPDATE ca_studio.job_run j SET worker_id=p_worker,lease_generation=j.lease_generation+1,
        lease_expires_at=clock_timestamp()+make_interval(secs=>p_lease_seconds)
    FROM candidate c WHERE j.run_id=c.run_id
    RETURNING j.run_id,j.lease_generation,j.requested_by,j.object_id,j.pipeline_version;
END
$recovery$;

REVOKE ALL ON FUNCTION ca_studio.c1_pipeline_claim_recovery(uuid,integer,boolean) FROM PUBLIC,coreanalytics_app;
GRANT EXECUTE ON FUNCTION ca_studio.c1_pipeline_claim_recovery(uuid,integer,boolean) TO coreanalytics_pipeline_worker;

CREATE OR REPLACE FUNCTION ca_studio.c1_pipeline_claim_recovery(p_worker uuid,p_lease_seconds integer)
RETURNS TABLE(run_id uuid,lease_generation bigint,requested_by uuid,object_id uuid,pipeline_version integer)
LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $pipeline$
    SELECT * FROM ca_studio.c1_pipeline_claim_recovery(p_worker,p_lease_seconds,false);
$pipeline$;

CREATE OR REPLACE FUNCTION ca_studio.c1_pipeline_leased_document(p_run uuid,p_worker uuid,p_generation bigint)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $document$
DECLARE v_document jsonb;
BEGIN
    SELECT d.document->'definition' INTO v_document FROM ca_studio.job_run j
    JOIN ca_studio.object_document d ON (d.object_type,d.object_id,d.version)
        =(j.object_type,j.object_id,j.pipeline_version)
    WHERE j.run_id=p_run AND j.object_type IN ('PIPELINE','DATASET') AND j.run_status='RUNNING'
        AND j.worker_id=p_worker AND j.lease_generation=p_generation
        AND j.lease_expires_at>clock_timestamp();
    IF v_document IS NULL THEN RAISE EXCEPTION 'PIPELINE_LEASE_LOST'; END IF;
    RETURN v_document;
END
$document$;

CREATE OR REPLACE FUNCTION ca_studio.c1_pipeline_execution_authorize(p_run uuid,p_worker uuid,p_generation bigint)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $authorize$
DECLARE v_allowed boolean;
BEGIN
    IF EXISTS (SELECT 1 FROM ca_studio.job_run WHERE run_id=p_run AND object_type='DATASET') THEN
        RETURN EXISTS (
            SELECT 1 FROM ca_studio.job_run j JOIN ca_studio.object_catalog c
              ON c.object_type='DATASET' AND c.object_id=j.object_id
             AND c.object_status='NATIVE_STORED_DATASET' AND c.current_version=j.pipeline_version
            WHERE j.run_id=p_run AND j.object_type='DATASET' AND j.run_status='RUNNING'
              AND j.worker_id=p_worker AND j.lease_generation=p_generation
              AND j.lease_expires_at>clock_timestamp() AND NOT j.cancel_requested
              AND ca_studio.c1_pipeline_input_context(j.requested_by,j.object_id,true) IS NOT NULL
        );
    END IF;
    SELECT EXISTS (
        SELECT 1 FROM ca_studio.job_run j
        JOIN ca_studio.object_catalog c ON (c.object_type,c.object_id)=(j.object_type,j.object_id)
        JOIN ca_studio.object_owner o ON (o.object_type,o.object_id)=(j.object_type,j.object_id)
        JOIN ca_studio.object_document d ON (d.object_type,d.object_id,d.version)
            =(j.object_type,j.object_id,j.pipeline_version)
        JOIN ca_identity.user_account u ON u.user_id=j.requested_by AND u.is_active AND NOT u.is_locked
        WHERE j.run_id=p_run AND j.object_type='PIPELINE' AND j.run_status='RUNNING'
          AND j.worker_id=p_worker AND j.lease_generation=p_generation
          AND j.lease_expires_at>clock_timestamp()
          AND d.document->>'definition_state'='NATIVE_EXECUTABLE'
          AND jsonb_typeof(d.document#>'{definition,graph,sources}')='array'
          AND jsonb_array_length(d.document#>'{definition,graph,sources}')>0
          AND ca_studio.c1_pipeline_direct_sources_ready(j.requested_by,d.document#>'{definition,graph}')
          AND jsonb_typeof(d.document#>'{definition,graph,outputs}')='array'
          AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(d.document#>'{definition,graph,outputs}') output
                          WHERE output ? 'destination')
          AND EXISTS (
              SELECT 1 FROM ca_identity.user_group_member gm
              JOIN ca_identity.user_group g ON g.group_id=gm.group_id AND g.is_active
              JOIN ca_identity.group_menu_access access ON access.group_id=g.group_id AND access.can_view
              JOIN ca_identity.menu menu ON menu.menu_id=access.menu_id AND menu.is_active
              WHERE gm.user_id=j.requested_by AND menu.menu_code='DATA_STUDIO'
          )
          AND (o.owner_user_id=j.requested_by OR EXISTS (
              SELECT 1 FROM ca_identity.user_group_member gm
              JOIN ca_identity.user_group g ON g.group_id=gm.group_id AND g.is_active
              JOIN ca_studio.object_admin_group ag ON ag.group_id=g.group_id
              WHERE gm.user_id=j.requested_by
          ) OR EXISTS (
              SELECT 1 FROM ca_studio.object_share share
              WHERE (share.object_type,share.object_id)=(j.object_type,j.object_id)
                AND share.access_role='EDITOR'
                AND ((share.principal_type='USER' AND share.principal_id=j.requested_by)
                  OR (share.principal_type='GROUP' AND EXISTS (
                      SELECT 1 FROM ca_identity.user_group_member gm
                      JOIN ca_identity.user_group g ON g.group_id=gm.group_id AND g.is_active
                      WHERE gm.user_id=j.requested_by AND gm.group_id=share.principal_id
                  )))
          ))
    ) INTO v_allowed;
    RETURN v_allowed;
EXCEPTION WHEN data_exception THEN
    RETURN false;
END
$authorize$;

CREATE OR REPLACE FUNCTION ca_studio.c1_pipeline_direct_source(
    p_run uuid,p_worker uuid,p_generation bigint,p_dataset uuid
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $source$
DECLARE
    actor uuid;
    ingest boolean;
    input jsonb;
    snapshot ca_studio.pipeline_source_snapshot%ROWTYPE;
    denied CONSTANT jsonb := '{"success":false,"code":"BATCH_SOURCE_NOT_AVAILABLE"}';
BEGIN
    IF p_run IS NULL OR p_worker IS NULL OR p_generation IS NULL OR p_dataset IS NULL THEN RETURN denied; END IF;
    IF NOT ca_studio.c1_pipeline_execution_authorize(p_run,p_worker,p_generation) THEN RETURN denied; END IF;
    SELECT j.requested_by,j.object_type='DATASET' INTO actor,ingest FROM ca_studio.job_run j
    JOIN ca_studio.object_document doc ON (doc.object_type,doc.object_id,doc.version)=(j.object_type,j.object_id,j.pipeline_version)
    WHERE j.run_id=p_run AND j.object_type IN ('PIPELINE','DATASET') AND (j.object_type='PIPELINE' OR j.object_id=p_dataset) AND j.run_status='RUNNING'
      AND j.worker_id=p_worker AND j.lease_generation=p_generation AND j.lease_expires_at>clock_timestamp()
      AND NOT j.cancel_requested AND doc.document->>'source'='POSTGRES_NATIVE' AND EXISTS (
          SELECT 1 FROM jsonb_array_elements(doc.document#>'{definition,graph,sources}') s
          WHERE s->>'kind'='dataset' AND (s->>'dataset_id')::uuid=p_dataset)
    FOR SHARE OF j;
    IF NOT FOUND THEN RETURN denied; END IF;
    input := ca_studio.c1_pipeline_input_context(actor,p_dataset,ingest);
    IF input IS NULL THEN RETURN denied; END IF;
    INSERT INTO ca_studio.pipeline_source_snapshot(run_id,dataset_id,lease_generation,protected,authorization_token)
        VALUES(p_run,p_dataset,p_generation,(input->>'row_policy_enabled')::boolean,input->>'authorization_token')
    ON CONFLICT DO NOTHING;
    SELECT * INTO snapshot FROM ca_studio.pipeline_source_snapshot WHERE run_id=p_run AND dataset_id=p_dataset;
    IF snapshot.lease_generation IS DISTINCT FROM p_generation OR
        snapshot.authorization_token IS DISTINCT FROM input->>'authorization_token' THEN RETURN denied; END IF;
    RETURN jsonb_build_object('success',true,'data',input);
EXCEPTION WHEN data_exception THEN RETURN denied;
END
$source$;

CREATE OR REPLACE FUNCTION ca_studio.c1_pipeline_bound_inputs_current(p_run uuid,p_generation bigint)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $bound$
DECLARE
    actor uuid;
    ingest boolean;
    graph jsonb;
    identifier uuid;
    previous ca_studio.pipeline_source_snapshot%ROWTYPE;
    context jsonb;
BEGIN
    SELECT j.requested_by,d.document#>'{definition,graph}',j.object_type='DATASET' INTO actor,graph,ingest
    FROM ca_studio.job_run j JOIN ca_studio.object_document d
      ON (d.object_type,d.object_id,d.version)=(j.object_type,j.object_id,j.pipeline_version)
    WHERE j.run_id=p_run AND j.lease_generation=p_generation
      AND d.document->>'source'='POSTGRES_NATIVE';
    IF NOT FOUND OR jsonb_typeof(graph->'sources') IS DISTINCT FROM 'array' THEN RETURN false; END IF;
    FOR identifier IN SELECT DISTINCT (source->>'dataset_id')::uuid
        FROM jsonb_array_elements(graph->'sources') source WHERE source->>'kind'='dataset'
    LOOP
        SELECT * INTO previous FROM ca_studio.pipeline_source_snapshot WHERE run_id=p_run AND dataset_id=identifier;
        context := ca_studio.c1_pipeline_input_context(actor,identifier,ingest);
        IF context IS NULL OR previous.lease_generation IS DISTINCT FROM p_generation
            OR previous.authorization_token IS DISTINCT FROM context->>'authorization_token' THEN RETURN false; END IF;
    END LOOP;
    RETURN true;
EXCEPTION WHEN data_exception THEN RETURN false;
END
$bound$;

CREATE OR REPLACE FUNCTION ca_studio.c1_pipeline_complete(
    p_run uuid,p_worker uuid,p_generation bigint,p_status text,p_manifest jsonb,p_error text
) RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $complete$
DECLARE
    v_status text;
    v_cancelled boolean;
    v_output jsonb;
    v_path text;
    v_index integer := 0;
BEGIN
    IF p_run IS NULL OR p_worker IS NULL OR p_generation IS NULL
       OR p_status IS NULL OR p_status NOT IN ('SUCCEEDED','FAILED','CANCELLED')
       OR (p_manifest IS NOT NULL AND (jsonb_typeof(p_manifest)<>'object'
           OR octet_length(p_manifest::text)>1048576))
       OR (p_error IS NOT NULL AND p_error !~ '^[A-Z][A-Z0-9_]{1,63}$')
       OR (p_status='SUCCEEDED' AND (p_manifest IS NULL OR p_error IS NOT NULL
           OR jsonb_typeof(p_manifest->'outputs') IS DISTINCT FROM 'array'
           OR jsonb_array_length(p_manifest->'outputs')>6))
       OR (p_status<>'SUCCEEDED' AND p_manifest IS NOT NULL) THEN
        RAISE EXCEPTION 'PIPELINE_COMPLETION_INVALID';
    END IF;
    IF p_status='SUCCEEDED' THEN
        SELECT cancel_requested INTO v_cancelled FROM ca_studio.job_run
        WHERE run_id=p_run AND object_type IN ('PIPELINE','DATASET') AND run_status='RUNNING'
            AND worker_id=p_worker AND lease_generation=p_generation AND lease_expires_at>clock_timestamp()
        FOR UPDATE;
        IF NOT FOUND THEN RAISE EXCEPTION 'PIPELINE_LEASE_LOST'; END IF;
        IF NOT v_cancelled AND NOT (ca_studio.c1_pipeline_execution_authorize(p_run,p_worker,p_generation)
            AND ca_studio.c1_pipeline_bound_inputs_current(p_run,p_generation)) THEN
            p_status := 'FAILED';
            p_manifest := NULL;
            p_error := 'BATCH_SOURCE_AUTHORIZATION_CHANGED';
        END IF;
    END IF;
    UPDATE ca_studio.job_run SET
        run_status=CASE WHEN cancel_requested THEN 'CANCELLED' ELSE p_status END,
        result_manifest=CASE WHEN cancel_requested THEN NULL ELSE p_manifest END,
        error_code=CASE WHEN cancel_requested THEN NULL ELSE p_error END,
        worker_id=NULL,lease_expires_at=NULL,finished_at=clock_timestamp()
    WHERE run_id=p_run AND object_type IN ('PIPELINE','DATASET') AND run_status='RUNNING'
        AND worker_id=p_worker AND lease_generation=p_generation
        AND lease_expires_at>clock_timestamp()
    RETURNING run_status INTO v_status;
    IF NOT FOUND THEN RAISE EXCEPTION 'PIPELINE_LEASE_LOST'; END IF;
    IF v_status='SUCCEEDED' THEN
        IF EXISTS (SELECT 1 FROM ca_studio.job_run WHERE run_id=p_run AND object_type='DATASET')
           AND (jsonb_array_length(p_manifest->'outputs')<>1
                OR p_manifest#>>'{outputs,0,id}' IS DISTINCT FROM 'output') THEN
            RAISE EXCEPTION 'PIPELINE_OUTPUT_INVALID';
        END IF;
        FOR v_output IN SELECT value FROM jsonb_array_elements(p_manifest->'outputs')
        LOOP
            v_path := p_run::text||'/output-'||v_index;
            IF jsonb_typeof(v_output) IS DISTINCT FROM 'object'
               OR coalesce(length(v_output->>'id'),0) NOT BETWEEN 1 AND 80
               OR coalesce(length(btrim(v_output->>'name')),0) NOT BETWEEN 1 AND 150
               OR v_output->>'path' IS DISTINCT FROM v_path
               OR jsonb_typeof(v_output->'row_count') IS DISTINCT FROM 'number'
               OR (v_output->>'row_count') !~ '^(0|[1-9][0-9]{0,17})$'
               OR jsonb_typeof(v_output->'schema') IS DISTINCT FROM 'object'
               OR v_output->'schema'->>'type' IS DISTINCT FROM 'struct'
               OR jsonb_typeof(v_output->'schema'->'fields') IS DISTINCT FROM 'array' THEN
                RAISE EXCEPTION 'PIPELINE_OUTPUT_INVALID';
            END IF;
            INSERT INTO ca_studio.pipeline_output(run_id,output_node_id,output_name,storage_path,row_count,schema_json)
            VALUES(p_run,v_output->>'id',v_output->>'name',v_path,
                   (v_output->>'row_count')::bigint,v_output->'schema');
            v_index:=v_index+1;
        END LOOP;
    END IF;
    RETURN v_status;
END
$complete$;

CREATE FUNCTION ca_studio.c1_native_stored_snapshot(p_dataset uuid)
RETURNS jsonb LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $snapshot$
    SELECT jsonb_build_object('output_version_id',o.output_version_id,'run_id',j.run_id,
        'output_node_id',o.output_node_id,'row_count',o.row_count,'schema_json',o.schema_json::text,
        'output_name',o.output_name,'finished_at',j.finished_at)
    FROM ca_studio.job_run j JOIN ca_studio.pipeline_output o ON o.run_id=j.run_id
    WHERE j.object_type='DATASET' AND j.object_id=p_dataset AND j.run_status='SUCCEEDED'
      AND o.output_node_id='output' AND ca_studio.c1_pipeline_bound_inputs_current(j.run_id,j.lease_generation)
    ORDER BY j.finished_at DESC,j.run_id DESC LIMIT 1;
$snapshot$;
REVOKE ALL ON FUNCTION ca_studio.c1_native_stored_snapshot(uuid) FROM PUBLIC,coreanalytics_app;

CREATE FUNCTION ca_studio.c1_native_stored_dataset(
    p_actor uuid,p_dataset uuid,p_epoch bigint,p_nonce uuid,p_payload text,p_signature text
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $stored$
DECLARE
    signing_key bytea;
    signing_context text;
    command jsonb;
    operation text;
    scope jsonb;
    selected_connection uuid;
    connection_version integer;
    dataset_name text;
    refresh_request uuid;
    source_context jsonb;
    snapshot jsonb;
    job ca_studio.job_run%ROWTYPE;
    denied CONSTANT jsonb := '{"success":false,"code":"NATIVE_DATASET_ACCESS_DENIED"}';
BEGIN
    IF current_database()<>'coreanalytics' OR session_user<>'coreanalytics_app'
       OR p_actor IS NULL OR p_epoch IS NULL OR p_nonce IS NULL
       OR abs(extract(epoch FROM clock_timestamp())-p_epoch)>30
       OR p_payload IS NULL OR octet_length(p_payload)>16000
       OR p_signature IS NULL OR p_signature !~ '^[a-f0-9]{64}$' THEN RETURN denied; END IF;
    SELECT secret INTO signing_key FROM ca_studio_preview.signing_secret WHERE singleton=1;
    signing_context := p_actor||'|DATASET|'||coalesce(p_dataset::text,'*')||'|'||p_epoch||'|'||p_nonce;
    IF signing_key IS NULL OR encode(public.hmac(
        convert_to('studio-native-stored-v1|'||signing_context||'|'||p_payload,'UTF8'),
        signing_key,'sha256'),'hex')<>p_signature THEN RETURN denied; END IF;
    command := p_payload::jsonb;
    operation := command->>'action';
    IF operation IS NULL OR operation NOT IN ('LIST','CREATE','REFRESH','SNAPSHOT')
       OR ((operation='LIST') IS DISTINCT FROM (p_dataset IS NULL)) THEN RETURN denied; END IF;

    IF operation='LIST' THEN
        scope := ca_studio.c1_native_preview_read(p_actor,'DATASET',NULL,p_epoch,p_nonce,
            encode(public.hmac(convert_to(signing_context,'UTF8'),signing_key,'sha256'),'hex'));
        IF scope->>'success' IS DISTINCT FROM 'true' THEN RETURN denied; END IF;
        RETURN jsonb_build_object('success',true,'data',(
            SELECT coalesce(jsonb_agg(jsonb_build_object(
                'dataset_id',c.object_id,'dataset_name',c.object_name,'effective_role',visible->>'effective_role',
                'description',coalesce(d.document->>'description',''),
                'created_at',c.created_at,'connection_id',b.connection_id,'connection_name',conn.object_name,
                'connector_type',m.connector_type,'source_schema',b.source_schema,'source_name',b.source_name,
                'source_type',b.source_type,'access_mode','STORED','origin_type','NATIVE_STORED',
                'storage_status',CASE WHEN published.snapshot IS NULL THEN 'NOT_READY' ELSE 'READY' END,
                'row_count',published.snapshot->'row_count','last_ingested_at',published.snapshot->'finished_at',
                'refresh_status',last_job.run_status,'refresh_error',last_job.error_code
            ) ORDER BY c.created_at DESC,c.object_id),'[]'::jsonb)
            FROM jsonb_array_elements(scope->'data') visible
            JOIN ca_studio.object_catalog c ON c.object_type='DATASET' AND c.object_id=(visible->>'object_id')::uuid
            JOIN ca_studio.object_document d ON (d.object_type,d.object_id,d.version)=(c.object_type,c.object_id,c.current_version)
            JOIN ca_studio.dataset_source_binding b ON b.dataset_id=c.object_id AND b.source_document_version=d.version
            JOIN ca_studio.object_catalog conn ON conn.object_type='CONNECTION' AND conn.object_id=b.connection_id
            JOIN ca_studio.connection_metadata m ON m.connection_id=b.connection_id
            LEFT JOIN LATERAL (
                SELECT ca_studio.c1_native_stored_snapshot(c.object_id) AS snapshot
                WHERE ca_studio.c1_pipeline_input_context(p_actor,c.object_id,true) IS NOT NULL
                OFFSET 0
            ) published ON true
            LEFT JOIN LATERAL (
                SELECT j.run_status,j.error_code FROM ca_studio.job_run j
                WHERE j.object_type='DATASET' AND j.object_id=c.object_id
                ORDER BY j.submitted_at DESC,j.run_id DESC LIMIT 1
            ) last_job ON true
            WHERE c.object_status='NATIVE_STORED_DATASET' AND visible->>'effective_role' IN ('OWNER','ADMIN')
        ));
    END IF;

    IF operation='CREATE' THEN
        selected_connection := (command->>'connection_id')::uuid;
        connection_version := (command->>'connection_version')::integer;
        dataset_name := btrim(command->>'dataset_name');
        IF selected_connection IS NULL OR coalesce(connection_version,0)<1
           OR coalesce(length(dataset_name),0) NOT BETWEEN 1 AND 150
           OR length(command->>'description')>1000
           OR coalesce(command->>'source_type','') NOT IN ('BASE TABLE','VIEW')
           OR coalesce(length(btrim(command->>'source_schema')),0) NOT BETWEEN 1 AND 255
           OR coalesce(length(btrim(command->>'source_name')),0) NOT BETWEEN 1 AND 255 THEN
            RETURN '{"success":false,"code":"DATASET_SOURCE_INVALID"}';
        END IF;
        PERFORM 1 FROM ca_studio.object_owner WHERE object_type='CONNECTION' AND object_id=selected_connection FOR SHARE;
        signing_context := p_actor||'|CONNECTION|'||selected_connection||'|'||p_epoch||'|'||p_nonce;
        scope := ca_studio.c1_native_connection_runtime(p_actor,selected_connection,p_epoch,p_nonce,'CHECK_SOURCE',connection_version,
            encode(public.hmac(convert_to('studio-runtime-v1|'||signing_context||'|CHECK_SOURCE|'||connection_version,
                'UTF8'),signing_key,'sha256'),'hex'));
        IF scope->>'success' IS DISTINCT FROM 'true' THEN RETURN scope; END IF;
        IF NOT EXISTS (SELECT 1 FROM ca_studio.connection_metadata m WHERE m.connection_id=selected_connection
                       AND m.connector_type IN ('postgresql','sqlserver')) THEN RETURN denied; END IF;
        PERFORM pg_advisory_xact_lock(44111,hashtext(lower(dataset_name)));
        IF EXISTS (SELECT 1 FROM ca_studio.object_catalog WHERE object_type='DATASET'
            AND object_status='NATIVE_STORED_DATASET' AND lower(object_name)=lower(dataset_name)) THEN
            RETURN '{"success":false,"code":"NATIVE_DATASET_DUPLICATE"}';
        END IF;
    ELSE
        IF operation='REFRESH' THEN
            PERFORM 1 FROM ca_studio.object_owner WHERE object_type='DATASET' AND object_id=p_dataset FOR UPDATE;
        END IF;
        source_context := ca_studio.c1_pipeline_input_context(p_actor,p_dataset,true);
        IF source_context IS NULL THEN RETURN denied; END IF;
        IF operation='SNAPSHOT' THEN
            snapshot := ca_studio.c1_native_stored_snapshot(p_dataset);
            IF snapshot IS NULL THEN RETURN '{"success":false,"code":"STORED_SNAPSHOT_NOT_READY"}'; END IF;
            RETURN jsonb_build_object('success',true,'data',snapshot);
        END IF;
        refresh_request := (command->>'request_id')::uuid;
        IF refresh_request IS NULL THEN RETURN denied; END IF;
        PERFORM pg_advisory_xact_lock(hashtext(p_actor::text),hashtext(refresh_request::text));
        SELECT j.* INTO job FROM ca_studio.job_run j WHERE j.requested_by=p_actor AND j.request_id=refresh_request;
        IF FOUND THEN
            IF job.object_type<>'DATASET' OR job.object_id<>p_dataset THEN
                RETURN '{"success":false,"code":"DATASET_REFRESH_REQUEST_CONFLICT"}';
            END IF;
        ELSE
            SELECT j.* INTO job FROM ca_studio.job_run j
            WHERE j.object_type='DATASET' AND j.object_id=p_dataset AND j.pipeline_version IS NOT NULL
              AND j.run_status IN ('QUEUED','RUNNING');
        END IF;
        IF job.run_id IS NOT NULL THEN
            RETURN jsonb_build_object('success',true,'data',jsonb_build_object('run_id',job.run_id,'run_status',job.run_status));
        END IF;
    END IF;

    IF abs(extract(epoch FROM clock_timestamp())-p_epoch)>30 THEN RETURN denied; END IF;
    INSERT INTO ca_studio.access_request_nonce VALUES(p_nonce,to_timestamp(p_epoch+31)) ON CONFLICT DO NOTHING;
    IF NOT FOUND THEN RETURN denied; END IF;
    DELETE FROM ca_studio.access_request_nonce WHERE nonce IN (
        SELECT nonce FROM ca_studio.access_request_nonce WHERE expires_at<clock_timestamp()
        ORDER BY expires_at LIMIT 100 FOR UPDATE SKIP LOCKED
    );

    IF operation='CREATE' THEN
        INSERT INTO ca_studio.object_catalog(object_type,object_id,object_name,object_status,created_by)
        VALUES('DATASET',p_dataset,dataset_name,'NATIVE_STORED_DATASET',p_actor);
        INSERT INTO ca_studio.object_owner(object_type,object_id,owner_user_id) VALUES('DATASET',p_dataset,p_actor);
        INSERT INTO ca_studio.object_document(object_type,object_id,version,document,created_by)
        VALUES('DATASET',p_dataset,1,jsonb_build_object(
            'source','POSTGRES_NATIVE','definition_state','NATIVE_STORED_INGEST','source_version',1,
            'description',coalesce(command->>'description',''),'definition',jsonb_build_object(
                'nodes','[
                    {"id":"input","type":"pipeline","position":{"x":0,"y":0},"data":{"label":"Input Dataset"}},
                    {"id":"output","type":"pipeline","position":{"x":300,"y":0},"data":{"label":"Output Dataset"}}
                ]'::jsonb,'edges','[{"id":"edge","source":"input","target":"output"}]'::jsonb,'graph',jsonb_build_object(
                    'sources',jsonb_build_array(jsonb_build_object('id','input','kind','dataset','dataset_id',p_dataset)),
                    'nodes','[]'::jsonb,'outputs',jsonb_build_array(jsonb_build_object(
                        'id','output','name',dataset_name,'input','{"node":"input","port":"main"}'::jsonb))))),p_actor);
        INSERT INTO ca_studio.dataset_source_binding(dataset_id,source_document_version,connection_id,
            access_mode,source_kind,source_schema,source_name,source_type)
        VALUES(p_dataset,1,selected_connection,'STORED','RELATION',command->>'source_schema',
            command->>'source_name',command->>'source_type');
        INSERT INTO ca_studio.change_audit(actor_user_id,action,object_type,object_id,result_code)
        VALUES(p_actor,'NATIVE_STORED_CREATE','DATASET',p_dataset,'OK');
        RETURN jsonb_build_object('success',true,'data',jsonb_build_object('dataset_id',p_dataset));
    END IF;

    INSERT INTO ca_studio.job_run(run_id,object_type,object_id,requested_by,run_status,request_id,pipeline_version)
    VALUES(gen_random_uuid(),'DATASET',p_dataset,p_actor,'QUEUED',refresh_request,(source_context->>'dataset_version')::integer)
    RETURNING * INTO job;
    RETURN jsonb_build_object('success',true,'data',jsonb_build_object('run_id',job.run_id,'run_status',job.run_status));
EXCEPTION WHEN data_exception THEN RETURN denied;
END
$stored$;
REVOKE ALL ON FUNCTION ca_studio.c1_native_stored_dataset(uuid,uuid,bigint,uuid,text,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION ca_studio.c1_native_stored_dataset(uuid,uuid,bigint,uuid,text,text) TO coreanalytics_app;
