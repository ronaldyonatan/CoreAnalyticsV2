-- Pin the authorization used to read each dataset before a worker can materialize it.
CREATE TABLE ca_studio.pipeline_source_snapshot (
    run_id uuid NOT NULL REFERENCES ca_studio.job_run(run_id),
    dataset_id uuid NOT NULL REFERENCES ca_studio.dataset_source_binding(dataset_id),
    lease_generation bigint NOT NULL,
    protected boolean NOT NULL,
    authorization_token text NOT NULL CHECK (authorization_token ~ '^[0-9a-f]{64}$'),
    PRIMARY KEY (run_id,dataset_id)
);
REVOKE ALL ON ca_studio.pipeline_source_snapshot FROM PUBLIC,coreanalytics_app;

-- Only the pipeline owner/admin source permissions used by the existing worker
-- are sufficient for batch execution. Preview sharing does not grant batch access.
CREATE FUNCTION ca_studio.c1_pipeline_input_context(p_actor uuid,p_dataset uuid)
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
    WHERE dataset.object_type='DATASET' AND dataset.object_id=p_dataset AND dataset.object_status='NATIVE_DIRECT_DATASET'
        AND binding.access_mode='DIRECT' AND binding.source_kind='RELATION'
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
    token := encode(public.hmac(convert_to(jsonb_build_array('pipeline-source-v1',p_actor,p_dataset,
        source.dataset_version,source.connection_id,source.connection_version,encode(source.nonce,'hex'),
        CASE WHEN rule.enabled THEN rule.version ELSE 0 END,restriction)::text,'UTF8'),signing_key,'sha256'),'hex');
    RETURN jsonb_build_object(
        'object_status','NATIVE_DIRECT_DATASET','access_mode','DIRECT','source_kind','RELATION',
        'connector_type',source.connector_type,'connection_active',true,'connection_id',source.connection_id,
        'source_schema',source.source_schema,'source_name',source.source_name,'source_type',source.source_type,
        'dataset_version',source.dataset_version,'connection_version',source.connection_version,
        'row_policy_enabled',coalesce(rule.enabled,false),'restriction',restriction,'authorization_token',token);
EXCEPTION WHEN data_exception THEN RETURN NULL;
END
$input$;
REVOKE ALL ON FUNCTION ca_studio.c1_pipeline_input_context(uuid,uuid) FROM PUBLIC,coreanalytics_app;

CREATE OR REPLACE FUNCTION ca_studio.c1_pipeline_direct_sources_ready(p_actor uuid,p_graph jsonb)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $ready$
DECLARE source jsonb;
BEGIN
    IF p_actor IS NULL OR jsonb_typeof(p_graph) IS DISTINCT FROM 'object'
       OR jsonb_typeof(p_graph->'sources') IS DISTINCT FROM 'array'
       OR jsonb_array_length(p_graph->'sources')=0
       OR jsonb_typeof(p_graph->'outputs') IS DISTINCT FROM 'array'
       OR EXISTS (SELECT 1 FROM jsonb_array_elements(p_graph->'outputs') output WHERE output ? 'destination') THEN
        RETURN false;
    END IF;
    FOR source IN SELECT value FROM jsonb_array_elements(p_graph->'sources') LOOP
        IF source->>'kind'='fixed' THEN CONTINUE; END IF;
        IF source->>'kind' IS DISTINCT FROM 'dataset' OR
            ca_studio.c1_pipeline_input_context(p_actor,(source->>'dataset_id')::uuid) IS NULL THEN RETURN false; END IF;
    END LOOP;
    RETURN true;
EXCEPTION WHEN data_exception THEN RETURN false;
END
$ready$;

CREATE OR REPLACE FUNCTION ca_studio.c1_pipeline_direct_source(
    p_run uuid,p_worker uuid,p_generation bigint,p_dataset uuid
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $source$
DECLARE
    actor uuid;
    input jsonb;
    snapshot ca_studio.pipeline_source_snapshot%ROWTYPE;
    denied CONSTANT jsonb := '{"success":false,"code":"BATCH_SOURCE_NOT_AVAILABLE"}';
BEGIN
    IF p_run IS NULL OR p_worker IS NULL OR p_generation IS NULL OR p_dataset IS NULL THEN RETURN denied; END IF;
    IF NOT ca_studio.c1_pipeline_execution_authorize(p_run,p_worker,p_generation) THEN RETURN denied; END IF;
    SELECT j.requested_by INTO actor FROM ca_studio.job_run j
    JOIN ca_studio.object_document doc ON (doc.object_type,doc.object_id,doc.version)=(j.object_type,j.object_id,j.pipeline_version)
    WHERE j.run_id=p_run AND j.object_type='PIPELINE' AND j.run_status='RUNNING'
      AND j.worker_id=p_worker AND j.lease_generation=p_generation AND j.lease_expires_at>clock_timestamp()
      AND NOT j.cancel_requested AND doc.document->>'source'='POSTGRES_NATIVE' AND EXISTS (
          SELECT 1 FROM jsonb_array_elements(doc.document#>'{definition,graph,sources}') s
          WHERE s->>'kind'='dataset' AND (s->>'dataset_id')::uuid=p_dataset)
    FOR SHARE OF j;
    IF NOT FOUND THEN RETURN denied; END IF;
    input := ca_studio.c1_pipeline_input_context(actor,p_dataset);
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

-- A changed policy, lease, credential, or dependency must not publish restricted results.
CREATE FUNCTION ca_studio.c1_pipeline_bound_inputs_current(p_run uuid,p_generation bigint)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $bound$
DECLARE
    actor uuid;
    graph jsonb;
    identifier uuid;
    previous ca_studio.pipeline_source_snapshot%ROWTYPE;
    context jsonb;
BEGIN
    SELECT j.requested_by,d.document#>'{definition,graph}' INTO actor,graph
    FROM ca_studio.job_run j JOIN ca_studio.object_document d
      ON (d.object_type,d.object_id,d.version)=(j.object_type,j.object_id,j.pipeline_version)
    WHERE j.run_id=p_run AND j.lease_generation=p_generation
      AND d.document->>'source'='POSTGRES_NATIVE';
    IF NOT FOUND OR jsonb_typeof(graph->'sources') IS DISTINCT FROM 'array' THEN RETURN false; END IF;
    FOR identifier IN SELECT DISTINCT (source->>'dataset_id')::uuid
        FROM jsonb_array_elements(graph->'sources') source WHERE source->>'kind'='dataset'
    LOOP
        SELECT * INTO previous FROM ca_studio.pipeline_source_snapshot WHERE run_id=p_run AND dataset_id=identifier;
        context := ca_studio.c1_pipeline_input_context(actor,identifier);
        IF context IS NULL OR previous.lease_generation IS DISTINCT FROM p_generation
            OR previous.authorization_token IS DISTINCT FROM context->>'authorization_token' THEN RETURN false; END IF;
    END LOOP;
    RETURN true;
EXCEPTION WHEN data_exception THEN RETURN false;
END
$bound$;
REVOKE ALL ON FUNCTION ca_studio.c1_pipeline_bound_inputs_current(uuid,bigint) FROM PUBLIC,coreanalytics_app;

-- The worker cannot publish an output from a stale or unpinned source.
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
        WHERE run_id=p_run AND object_type='PIPELINE' AND run_status='RUNNING'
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
    WHERE run_id=p_run AND object_type='PIPELINE' AND run_status='RUNNING'
        AND worker_id=p_worker AND lease_generation=p_generation
        AND lease_expires_at>clock_timestamp()
    RETURNING run_status INTO v_status;
    IF NOT FOUND THEN RAISE EXCEPTION 'PIPELINE_LEASE_LOST'; END IF;
    IF v_status='SUCCEEDED' THEN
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

-- Restricted materializations stay private to the requester, even after PDP is disabled.
CREATE OR REPLACE FUNCTION ca_studio.c1_native_pipeline_outputs(
    p_actor uuid,p_output uuid,p_epoch bigint,p_nonce uuid,p_signature text
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER
SET search_path=pg_catalog,pg_temp AS $outputs$
DECLARE
    v_key bytea;
    v_scope jsonb;
    v_datasets jsonb;
    v_rows jsonb;
    v_denied jsonb := '{"success":false,"code":"PIPELINE_OUTPUT_ACCESS_DENIED"}';
BEGIN
    IF current_database()<>'coreanalytics' OR session_user<>'coreanalytics_app'
       OR p_actor IS NULL OR p_epoch IS NULL OR p_nonce IS NULL
       OR abs(extract(epoch FROM clock_timestamp())-p_epoch)>30
       OR p_signature IS NULL OR p_signature !~ '^[a-f0-9]{64}$' THEN RETURN v_denied; END IF;
    SELECT secret INTO v_key FROM ca_studio_preview.signing_secret WHERE singleton=1;
    IF v_key IS NULL OR encode(public.hmac(convert_to('studio-pipeline-output-v1|'||p_actor||'|'||
        coalesce(p_output::text,'*')||'|'||p_epoch||'|'||p_nonce,'UTF8'),v_key,'sha256'),'hex')<>p_signature THEN
        RETURN v_denied;
    END IF;
    v_scope:=ca_studio.c1_native_preview_read(p_actor,'PIPELINE',NULL,p_epoch,p_nonce,
        encode(public.hmac(convert_to(p_actor||'|PIPELINE|*|'||p_epoch||'|'||p_nonce,'UTF8'),v_key,'sha256'),'hex'));
    IF (v_scope->>'success') IS DISTINCT FROM 'true' THEN RETURN v_denied; END IF;
    v_datasets:=ca_studio.c1_native_preview_read(p_actor,'DATASET',NULL,p_epoch,p_nonce,
        encode(public.hmac(convert_to(p_actor||'|DATASET|*|'||p_epoch||'|'||p_nonce,'UTF8'),v_key,'sha256'),'hex'));
    IF (v_datasets->>'success') IS DISTINCT FROM 'true' THEN RETURN v_denied; END IF;
    SELECT coalesce(jsonb_agg(jsonb_build_object(
        'output_version_id',o.output_version_id,'output_name',o.output_name,
        'output_node_id',o.output_node_id,'row_count',o.row_count,'schema_json',o.schema_json::text,
        'created_at',o.created_at,'run_id',o.run_id,'pipeline_id',j.object_id,
        'pipeline_name',c.object_name,'version',j.pipeline_version,'private_output',provenance.protected
    ) ORDER BY o.created_at DESC,o.output_version_id),'[]') INTO v_rows
    FROM ca_studio.pipeline_output o
    JOIN ca_studio.job_run j ON j.run_id=o.run_id AND j.object_type='PIPELINE' AND j.run_status='SUCCEEDED'
    JOIN ca_studio.object_catalog c ON c.object_type='PIPELINE' AND c.object_id=j.object_id
    JOIN ca_studio.object_document d ON (d.object_type,d.object_id,d.version)
        =(j.object_type,j.object_id,j.pipeline_version)
    JOIN jsonb_array_elements(v_scope->'data') visible ON visible->>'object_id'=j.object_id::text
    CROSS JOIN LATERAL (SELECT EXISTS (
          SELECT 1 FROM ca_studio.pipeline_source_snapshot pinned WHERE pinned.run_id=j.run_id AND pinned.protected
    ) AS protected) provenance
    WHERE (p_output IS NULL OR o.output_version_id=p_output)
      AND jsonb_typeof(d.document#>'{definition,graph,sources}')='array'
      AND jsonb_array_length(d.document#>'{definition,graph,sources}')>0
      AND CASE WHEN provenance.protected THEN
          j.requested_by=p_actor AND ca_studio.c1_pipeline_bound_inputs_current(j.run_id,j.lease_generation)
      ELSE
        NOT EXISTS (
          SELECT 1 FROM jsonb_array_elements(d.document#>'{definition,graph,sources}') source
          WHERE source->>'kind' IS DISTINCT FROM 'fixed'
            AND (
                source->>'kind' IS DISTINCT FROM 'dataset'
                OR NOT EXISTS (
                    SELECT 1 FROM ca_studio.object_catalog dataset
                    JOIN ca_studio.dataset_source_binding binding
                        ON binding.dataset_id=dataset.object_id
                       AND binding.source_document_version=dataset.current_version
                    JOIN jsonb_array_elements(v_datasets->'data') allowed
                        ON allowed->>'object_id'=dataset.object_id::text
                    WHERE dataset.object_type='DATASET' AND dataset.object_status='NATIVE_DIRECT_DATASET'
                      AND dataset.object_id::text=lower(source->>'dataset_id')
                      AND binding.access_mode='DIRECT'
                      AND NOT EXISTS (
                          SELECT 1 FROM ca_studio.row_access_policy policy
                          WHERE policy.dataset_id=dataset.object_id AND policy.enabled
                      )
                )
            )
      )
      END;
    IF p_output IS NOT NULL AND jsonb_array_length(v_rows)<>1 THEN RETURN v_denied; END IF;
    RETURN jsonb_build_object('success',true,'data',v_rows);
EXCEPTION WHEN invalid_parameter_value OR data_exception THEN
    RETURN v_denied;
END
$outputs$;
