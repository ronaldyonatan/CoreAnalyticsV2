-- Stage 1: native STORED snapshot to native Parquet output. No data or grant changes.
BEGIN;

DO $guard$
DECLARE current_body text;
BEGIN
    SELECT prosrc INTO current_body FROM pg_proc WHERE oid='ca_studio.c1_pipeline_input_context(uuid,uuid,boolean)'::regprocedure AND prosecdef;
    IF current_body = $newbody$
DECLARE
    source record;
    rule ca_studio.row_access_policy%ROWTYPE;
    restriction jsonb := '{"protected":false}';
    values_for_actor jsonb;
    signing_key bytea;
    token text;
    stored_authorization jsonb;
    stored_snapshot jsonb;
    stored_path text;
BEGIN
    -- STORED transformations reuse the existing snapshot access policy, not JDBC.
    -- p_ingest=true is deliberately unchanged (refresh and its historical token checks).
    IF p_ingest IS FALSE AND EXISTS (
        SELECT 1 FROM ca_studio.object_catalog c
        WHERE c.object_type='DATASET' AND c.object_id=p_dataset
          AND c.object_status='NATIVE_STORED_DATASET'
    ) THEN
        IF EXISTS (SELECT 1 FROM ca_studio.native_dataset_archive a WHERE a.dataset_id=p_dataset) THEN RETURN NULL; END IF;
        stored_authorization := ca_studio.c1_pipeline_input_context(p_actor,p_dataset,true);
        IF stored_authorization IS NULL OR stored_authorization->>'row_policy_enabled' IS DISTINCT FROM 'false' THEN RETURN NULL; END IF;
        stored_snapshot := ca_studio.c1_native_stored_snapshot(p_dataset);
        IF stored_snapshot IS NULL THEN RETURN NULL; END IF;
        -- Stage 1 admits native, successfully published ingestion artifacts only.
        -- A verified imported artifact without a native job remains preview-only.
        SELECT o.storage_path INTO stored_path
        FROM ca_studio.pipeline_output o JOIN ca_studio.job_run j ON j.run_id=o.run_id
        WHERE j.object_type='DATASET' AND j.object_id=p_dataset AND j.run_status='SUCCEEDED'
          AND o.output_version_id=(stored_snapshot->>'output_version_id')::uuid
          AND j.run_id=(stored_snapshot->>'run_id')::uuid
          AND o.output_node_id='output' AND stored_snapshot->>'output_node_id'='output'
          AND o.storage_path=j.run_id::text||'/output-0'
          AND o.row_count=(stored_snapshot->>'row_count')::bigint
          AND o.schema_json=(stored_snapshot->>'schema_json')::jsonb;
        IF NOT FOUND THEN RETURN NULL; END IF;
        SELECT secret INTO signing_key FROM ca_studio_preview.signing_secret WHERE singleton=1;
        IF signing_key IS NULL THEN RETURN NULL; END IF;
        token := encode(public.hmac(convert_to(jsonb_build_array('pipeline-stored-snapshot-v1',p_actor,p_dataset,
            stored_authorization->>'authorization_token',stored_snapshot,stored_path)::text,'UTF8'),signing_key,'sha256'),'hex');
        -- No connection identifier, version, target or credential is returned for Parquet.
        RETURN jsonb_build_object('object_status','NATIVE_STORED_DATASET','access_mode','STORED',
            'source_kind','PARQUET','row_policy_enabled',false,'restriction',jsonb_build_object('protected',false),
            'dataset_version',stored_authorization->'dataset_version','snapshot',stored_snapshot,
            'storage_path',stored_path,'authorization_token',token);
    END IF;
    SELECT dataset.current_version AS dataset_version,connection_object.current_version AS connection_version,
           binding.connection_id,binding.source_schema,binding.source_name,binding.source_type,
           connection.connector_type,vault.nonce,binding.source_kind,
           definition.document->'bounded_query' AS bounded_query,
           definition.document->>'query_text_digest' AS query_digest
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
    LEFT JOIN ca_studio.object_document definition ON binding.source_kind='QUERY' AND definition.object_type='DATASET'
        AND definition.object_id=binding.dataset_id AND definition.version=binding.source_document_version
    LEFT JOIN ca_studio.dataset_query_definition query ON query.dataset_id=binding.dataset_id AND binding.source_kind='QUERY'
    LEFT JOIN ca_studio.beam_verified_object proof ON proof.object_type='DATASET' AND proof.object_id=binding.dataset_id
        AND binding.source_kind='QUERY' AND proof.catalog_version + 1=definition.version
    JOIN ca_identity.user_account actor ON actor.user_id=p_actor AND actor.is_active AND NOT actor.is_locked
    WHERE dataset.object_type='DATASET' AND dataset.object_id=p_dataset AND dataset.object_status=CASE WHEN p_ingest THEN 'NATIVE_STORED_DATASET' ELSE 'NATIVE_DIRECT_DATASET' END
        AND binding.access_mode=CASE WHEN p_ingest THEN 'STORED' ELSE 'DIRECT' END
        AND (binding.source_kind='RELATION' OR (p_ingest AND binding.source_kind='QUERY'
            AND query.dialect=connection.connector_type
            AND definition.document->>'source'='POSTGRES_NATIVE'
            AND definition.document->>'definition_state'='NATIVE_STORED_INGEST'
            AND definition.document->'bounded_query'=proof.source_payload->'bounded_query'
            AND definition.document->>'query_text_digest'=proof.source_payload->>'query_text_digest'
            AND proof.source_payload#>'{pdp,active}'='false'::jsonb
            AND proof.source_payload ? 'access'
            AND definition.document->>'query_text_digest'=encode(public.digest(convert_to(query.query_text,'UTF8'),'sha256'),'hex')))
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
    token := encode(public.hmac(convert_to(jsonb_build_array(CASE WHEN source.source_kind='QUERY' THEN 'stored-bounded-query-v1' WHEN p_ingest THEN 'stored-source-v1' ELSE 'pipeline-source-v1' END,p_actor,p_dataset,
        source.dataset_version,source.connection_id,source.connection_version,encode(source.nonce,'hex'),
        CASE WHEN rule.enabled THEN rule.version ELSE 0 END,restriction)::text||
        CASE WHEN source.source_kind='QUERY' THEN jsonb_build_array(source.bounded_query,source.query_digest)::text ELSE '' END,
        'UTF8'),signing_key,'sha256'),'hex');
    RETURN jsonb_build_object(
        'object_status',CASE WHEN p_ingest THEN 'NATIVE_STORED_DATASET' ELSE 'NATIVE_DIRECT_DATASET' END,'access_mode',CASE WHEN p_ingest THEN 'STORED' ELSE 'DIRECT' END,'source_kind',source.source_kind,
        'connector_type',source.connector_type,'connection_active',true,'connection_id',source.connection_id,
        'source_schema',source.source_schema,'source_name',source.source_name,'source_type',source.source_type,
        'dataset_version',source.dataset_version,'connection_version',source.connection_version,
        'row_policy_enabled',coalesce(rule.enabled,false),'restriction',restriction,'authorization_token',token)
        || CASE WHEN source.source_kind='QUERY' THEN jsonb_build_object('bounded_query',source.bounded_query) ELSE '{}'::jsonb END;
EXCEPTION WHEN data_exception THEN RETURN NULL;
END
$newbody$ THEN RETURN; END IF;
    IF current_body IS DISTINCT FROM $oldbody$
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
           connection.connector_type,vault.nonce,binding.source_kind,
           definition.document->'bounded_query' AS bounded_query,
           definition.document->>'query_text_digest' AS query_digest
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
    LEFT JOIN ca_studio.object_document definition ON binding.source_kind='QUERY' AND definition.object_type='DATASET'
        AND definition.object_id=binding.dataset_id AND definition.version=binding.source_document_version
    LEFT JOIN ca_studio.dataset_query_definition query ON query.dataset_id=binding.dataset_id AND binding.source_kind='QUERY'
    LEFT JOIN ca_studio.beam_verified_object proof ON proof.object_type='DATASET' AND proof.object_id=binding.dataset_id
        AND binding.source_kind='QUERY' AND proof.catalog_version + 1=definition.version
    JOIN ca_identity.user_account actor ON actor.user_id=p_actor AND actor.is_active AND NOT actor.is_locked
    WHERE dataset.object_type='DATASET' AND dataset.object_id=p_dataset AND dataset.object_status=CASE WHEN p_ingest THEN 'NATIVE_STORED_DATASET' ELSE 'NATIVE_DIRECT_DATASET' END
        AND binding.access_mode=CASE WHEN p_ingest THEN 'STORED' ELSE 'DIRECT' END
        AND (binding.source_kind='RELATION' OR (p_ingest AND binding.source_kind='QUERY'
            AND query.dialect=connection.connector_type
            AND definition.document->>'source'='POSTGRES_NATIVE'
            AND definition.document->>'definition_state'='NATIVE_STORED_INGEST'
            AND definition.document->'bounded_query'=proof.source_payload->'bounded_query'
            AND definition.document->>'query_text_digest'=proof.source_payload->>'query_text_digest'
            AND proof.source_payload#>'{pdp,active}'='false'::jsonb
            AND proof.source_payload ? 'access'
            AND definition.document->>'query_text_digest'=encode(public.digest(convert_to(query.query_text,'UTF8'),'sha256'),'hex')))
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
    token := encode(public.hmac(convert_to(jsonb_build_array(CASE WHEN source.source_kind='QUERY' THEN 'stored-bounded-query-v1' WHEN p_ingest THEN 'stored-source-v1' ELSE 'pipeline-source-v1' END,p_actor,p_dataset,
        source.dataset_version,source.connection_id,source.connection_version,encode(source.nonce,'hex'),
        CASE WHEN rule.enabled THEN rule.version ELSE 0 END,restriction)::text||
        CASE WHEN source.source_kind='QUERY' THEN jsonb_build_array(source.bounded_query,source.query_digest)::text ELSE '' END,
        'UTF8'),signing_key,'sha256'),'hex');
    RETURN jsonb_build_object(
        'object_status',CASE WHEN p_ingest THEN 'NATIVE_STORED_DATASET' ELSE 'NATIVE_DIRECT_DATASET' END,'access_mode',CASE WHEN p_ingest THEN 'STORED' ELSE 'DIRECT' END,'source_kind',source.source_kind,
        'connector_type',source.connector_type,'connection_active',true,'connection_id',source.connection_id,
        'source_schema',source.source_schema,'source_name',source.source_name,'source_type',source.source_type,
        'dataset_version',source.dataset_version,'connection_version',source.connection_version,
        'row_policy_enabled',coalesce(rule.enabled,false),'restriction',restriction,'authorization_token',token)
        || CASE WHEN source.source_kind='QUERY' THEN jsonb_build_object('bounded_query',source.bounded_query) ELSE '{}'::jsonb END;
EXCEPTION WHEN data_exception THEN RETURN NULL;
END
$oldbody$ THEN
        RAISE EXCEPTION 'Unexpected baseline: c1_pipeline_input_context(uuid,uuid,boolean); transaction rolled back';
    END IF;
    EXECUTE $definition$CREATE OR REPLACE FUNCTION ca_studio.c1_pipeline_input_context(p_actor uuid,p_dataset uuid,p_ingest boolean)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $input$
DECLARE
    source record;
    rule ca_studio.row_access_policy%ROWTYPE;
    restriction jsonb := '{"protected":false}';
    values_for_actor jsonb;
    signing_key bytea;
    token text;
    stored_authorization jsonb;
    stored_snapshot jsonb;
    stored_path text;
BEGIN
    -- STORED transformations reuse the existing snapshot access policy, not JDBC.
    -- p_ingest=true is deliberately unchanged (refresh and its historical token checks).
    IF p_ingest IS FALSE AND EXISTS (
        SELECT 1 FROM ca_studio.object_catalog c
        WHERE c.object_type='DATASET' AND c.object_id=p_dataset
          AND c.object_status='NATIVE_STORED_DATASET'
    ) THEN
        IF EXISTS (SELECT 1 FROM ca_studio.native_dataset_archive a WHERE a.dataset_id=p_dataset) THEN RETURN NULL; END IF;
        stored_authorization := ca_studio.c1_pipeline_input_context(p_actor,p_dataset,true);
        IF stored_authorization IS NULL OR stored_authorization->>'row_policy_enabled' IS DISTINCT FROM 'false' THEN RETURN NULL; END IF;
        stored_snapshot := ca_studio.c1_native_stored_snapshot(p_dataset);
        IF stored_snapshot IS NULL THEN RETURN NULL; END IF;
        -- Stage 1 admits native, successfully published ingestion artifacts only.
        -- A verified imported artifact without a native job remains preview-only.
        SELECT o.storage_path INTO stored_path
        FROM ca_studio.pipeline_output o JOIN ca_studio.job_run j ON j.run_id=o.run_id
        WHERE j.object_type='DATASET' AND j.object_id=p_dataset AND j.run_status='SUCCEEDED'
          AND o.output_version_id=(stored_snapshot->>'output_version_id')::uuid
          AND j.run_id=(stored_snapshot->>'run_id')::uuid
          AND o.output_node_id='output' AND stored_snapshot->>'output_node_id'='output'
          AND o.storage_path=j.run_id::text||'/output-0'
          AND o.row_count=(stored_snapshot->>'row_count')::bigint
          AND o.schema_json=(stored_snapshot->>'schema_json')::jsonb;
        IF NOT FOUND THEN RETURN NULL; END IF;
        SELECT secret INTO signing_key FROM ca_studio_preview.signing_secret WHERE singleton=1;
        IF signing_key IS NULL THEN RETURN NULL; END IF;
        token := encode(public.hmac(convert_to(jsonb_build_array('pipeline-stored-snapshot-v1',p_actor,p_dataset,
            stored_authorization->>'authorization_token',stored_snapshot,stored_path)::text,'UTF8'),signing_key,'sha256'),'hex');
        -- No connection identifier, version, target or credential is returned for Parquet.
        RETURN jsonb_build_object('object_status','NATIVE_STORED_DATASET','access_mode','STORED',
            'source_kind','PARQUET','row_policy_enabled',false,'restriction',jsonb_build_object('protected',false),
            'dataset_version',stored_authorization->'dataset_version','snapshot',stored_snapshot,
            'storage_path',stored_path,'authorization_token',token);
    END IF;
    SELECT dataset.current_version AS dataset_version,connection_object.current_version AS connection_version,
           binding.connection_id,binding.source_schema,binding.source_name,binding.source_type,
           connection.connector_type,vault.nonce,binding.source_kind,
           definition.document->'bounded_query' AS bounded_query,
           definition.document->>'query_text_digest' AS query_digest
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
    LEFT JOIN ca_studio.object_document definition ON binding.source_kind='QUERY' AND definition.object_type='DATASET'
        AND definition.object_id=binding.dataset_id AND definition.version=binding.source_document_version
    LEFT JOIN ca_studio.dataset_query_definition query ON query.dataset_id=binding.dataset_id AND binding.source_kind='QUERY'
    LEFT JOIN ca_studio.beam_verified_object proof ON proof.object_type='DATASET' AND proof.object_id=binding.dataset_id
        AND binding.source_kind='QUERY' AND proof.catalog_version + 1=definition.version
    JOIN ca_identity.user_account actor ON actor.user_id=p_actor AND actor.is_active AND NOT actor.is_locked
    WHERE dataset.object_type='DATASET' AND dataset.object_id=p_dataset AND dataset.object_status=CASE WHEN p_ingest THEN 'NATIVE_STORED_DATASET' ELSE 'NATIVE_DIRECT_DATASET' END
        AND binding.access_mode=CASE WHEN p_ingest THEN 'STORED' ELSE 'DIRECT' END
        AND (binding.source_kind='RELATION' OR (p_ingest AND binding.source_kind='QUERY'
            AND query.dialect=connection.connector_type
            AND definition.document->>'source'='POSTGRES_NATIVE'
            AND definition.document->>'definition_state'='NATIVE_STORED_INGEST'
            AND definition.document->'bounded_query'=proof.source_payload->'bounded_query'
            AND definition.document->>'query_text_digest'=proof.source_payload->>'query_text_digest'
            AND proof.source_payload#>'{pdp,active}'='false'::jsonb
            AND proof.source_payload ? 'access'
            AND definition.document->>'query_text_digest'=encode(public.digest(convert_to(query.query_text,'UTF8'),'sha256'),'hex')))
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
    token := encode(public.hmac(convert_to(jsonb_build_array(CASE WHEN source.source_kind='QUERY' THEN 'stored-bounded-query-v1' WHEN p_ingest THEN 'stored-source-v1' ELSE 'pipeline-source-v1' END,p_actor,p_dataset,
        source.dataset_version,source.connection_id,source.connection_version,encode(source.nonce,'hex'),
        CASE WHEN rule.enabled THEN rule.version ELSE 0 END,restriction)::text||
        CASE WHEN source.source_kind='QUERY' THEN jsonb_build_array(source.bounded_query,source.query_digest)::text ELSE '' END,
        'UTF8'),signing_key,'sha256'),'hex');
    RETURN jsonb_build_object(
        'object_status',CASE WHEN p_ingest THEN 'NATIVE_STORED_DATASET' ELSE 'NATIVE_DIRECT_DATASET' END,'access_mode',CASE WHEN p_ingest THEN 'STORED' ELSE 'DIRECT' END,'source_kind',source.source_kind,
        'connector_type',source.connector_type,'connection_active',true,'connection_id',source.connection_id,
        'source_schema',source.source_schema,'source_name',source.source_name,'source_type',source.source_type,
        'dataset_version',source.dataset_version,'connection_version',source.connection_version,
        'row_policy_enabled',coalesce(rule.enabled,false),'restriction',restriction,'authorization_token',token)
        || CASE WHEN source.source_kind='QUERY' THEN jsonb_build_object('bounded_query',source.bounded_query) ELSE '{}'::jsonb END;
EXCEPTION WHEN data_exception THEN RETURN NULL;
END
$input$;$definition$;
END
$guard$;

DO $guard$
DECLARE current_body text;
BEGIN
    SELECT prosrc INTO current_body FROM pg_proc WHERE oid='ca_studio.c1_native_pipeline_worker_outputs(uuid,uuid,bigint,uuid,text)'::regprocedure AND prosecdef;
    IF current_body = $newbody$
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
                    WHERE dataset.object_type='DATASET'
                      AND dataset.object_id::text=lower(source->>'dataset_id')
                      AND ((dataset.object_status='NATIVE_DIRECT_DATASET' AND binding.access_mode='DIRECT')
                        OR (dataset.object_status='NATIVE_STORED_DATASET' AND binding.access_mode='STORED'
                            AND ca_studio.c1_pipeline_input_context(p_actor,dataset.object_id,false) IS NOT NULL))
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
$newbody$ THEN RETURN; END IF;
    IF current_body IS DISTINCT FROM $oldbody$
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
$oldbody$ THEN
        RAISE EXCEPTION 'Unexpected baseline: c1_native_pipeline_worker_outputs(uuid,uuid,bigint,uuid,text); transaction rolled back';
    END IF;
    EXECUTE $definition$CREATE OR REPLACE FUNCTION ca_studio.c1_native_pipeline_worker_outputs(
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
                    WHERE dataset.object_type='DATASET'
                      AND dataset.object_id::text=lower(source->>'dataset_id')
                      AND ((dataset.object_status='NATIVE_DIRECT_DATASET' AND binding.access_mode='DIRECT')
                        OR (dataset.object_status='NATIVE_STORED_DATASET' AND binding.access_mode='STORED'
                            AND ca_studio.c1_pipeline_input_context(p_actor,dataset.object_id,false) IS NOT NULL))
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
$outputs$;$definition$;
END
$guard$;

DO $guard$
DECLARE current_body text;
BEGIN
    SELECT prosrc INTO current_body FROM pg_proc WHERE oid='ca_studio.c1_native_stored_dataset(uuid,uuid,bigint,uuid,text,text)'::regprocedure AND prosecdef;
    IF current_body = $newbody$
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
                'owner_name',(SELECT coalesce(nullif(u.display_name,''),u.username) FROM ca_identity.user_account u WHERE u.user_id=(visible->>'owner_user_id')::uuid),
                'description',coalesce(d.document->>'description',''),
                'created_at',c.created_at,'connection_id',b.connection_id,'connection_name',conn.object_name,
                'connector_type',m.connector_type,'source_schema',b.source_schema,'source_name',b.source_name,
                'source_type',b.source_type,'access_mode','STORED','origin_type','NATIVE_STORED',
                'storage_status',CASE WHEN published.snapshot IS NULL THEN 'NOT_READY' ELSE 'READY' END,
                'pipeline_execution_ready',CASE WHEN published.snapshot IS NULL THEN false
                    ELSE ca_studio.c1_pipeline_input_context(p_actor,c.object_id,false) IS NOT NULL END,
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
$newbody$ THEN RETURN; END IF;
    IF current_body IS DISTINCT FROM $oldbody$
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
                'owner_name',(SELECT coalesce(nullif(u.display_name,''),u.username) FROM ca_identity.user_account u WHERE u.user_id=(visible->>'owner_user_id')::uuid),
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
$oldbody$ THEN
        RAISE EXCEPTION 'Unexpected baseline: c1_native_stored_dataset(uuid,uuid,bigint,uuid,text,text); transaction rolled back';
    END IF;
    EXECUTE $definition$CREATE OR REPLACE FUNCTION ca_studio.c1_native_stored_dataset(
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
                'owner_name',(SELECT coalesce(nullif(u.display_name,''),u.username) FROM ca_identity.user_account u WHERE u.user_id=(visible->>'owner_user_id')::uuid),
                'description',coalesce(d.document->>'description',''),
                'created_at',c.created_at,'connection_id',b.connection_id,'connection_name',conn.object_name,
                'connector_type',m.connector_type,'source_schema',b.source_schema,'source_name',b.source_name,
                'source_type',b.source_type,'access_mode','STORED','origin_type','NATIVE_STORED',
                'storage_status',CASE WHEN published.snapshot IS NULL THEN 'NOT_READY' ELSE 'READY' END,
                'pipeline_execution_ready',CASE WHEN published.snapshot IS NULL THEN false
                    ELSE ca_studio.c1_pipeline_input_context(p_actor,c.object_id,false) IS NOT NULL END,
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
$stored$;$definition$;
END
$guard$;

COMMIT;
