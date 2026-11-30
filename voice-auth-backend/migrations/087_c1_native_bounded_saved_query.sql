-- Admit verified bounded saved queries to the STORED lease path. Workers
-- receive a structured plan. Raw SQL remains in the private definition table.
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
$input$;

CREATE OR REPLACE VIEW ca_studio.beam_native_candidate_source AS
WITH verified AS (
    SELECT c.object_type,c.object_id,c.object_name,c.current_version AS source_version,
        doc.document,checkpoint.source_payload,b.connection_id,m.connector_type,b.access_mode,b.source_kind,
        b.source_schema,b.source_name,b.source_type,query.query_text,
        checkpoint.source_payload ? 'access' AS access_reverified,
        encode(public.digest(convert_to(jsonb_build_object(
            'document',doc.document,'checkpoint',checkpoint.source_payload,'name',c.object_name,
            'owner',own.owner_user_id,'shares',access.shares,
            'connection_id',b.connection_id,'connector_type',m.connector_type,'access_mode',b.access_mode,
            'source_kind',b.source_kind,'schema',b.source_schema,'name_at_source',b.source_name,
            'source_type',b.source_type)::text,'UTF8'),'sha256'),'hex') AS fingerprint
    FROM ca_studio.object_catalog c
    JOIN ca_studio.object_owner own USING (object_type,object_id)
    JOIN ca_studio.object_document doc ON (doc.object_type,doc.object_id,doc.version)
        =(c.object_type,c.object_id,c.current_version)
    JOIN ca_studio.beam_verified_object checkpoint ON
        (checkpoint.object_type,checkpoint.object_id)=(c.object_type,c.object_id)
    LEFT JOIN ca_studio.dataset_source_binding b ON c.object_type='DATASET' AND b.dataset_id=c.object_id
        AND b.source_document_version=c.current_version
    LEFT JOIN ca_studio.connection_metadata m ON m.connection_id=b.connection_id
    LEFT JOIN ca_studio.dataset_query_definition query ON query.dataset_id=b.dataset_id
        AND b.source_kind='QUERY' AND query.dialect=m.connector_type
    LEFT JOIN LATERAL (
        SELECT coalesce(jsonb_agg(jsonb_build_array(s.principal_type,s.principal_id,s.access_role)
                ORDER BY s.principal_type,s.principal_id,s.access_role),'[]'::jsonb) AS shares
        FROM ca_studio.object_share s WHERE (s.object_type,s.object_id)=(c.object_type,c.object_id)
    ) access ON true
    WHERE c.object_status='SHADOW_CATALOG_ONLY' AND c.object_type IN ('DATASET','PIPELINE')
        AND c.current_version=checkpoint.catalog_version AND c.current_version<2147483647
        AND doc.document->>'source'='BEAM'
        AND (NOT checkpoint.source_payload ? 'access'
             OR checkpoint.source_payload->'access'=jsonb_build_object('owner',own.owner_user_id,'shares',access.shares))
),
datasets AS (
    SELECT v.*,v.document->'definition' AS original,
        CASE WHEN v.access_mode='DIRECT' THEN 'NATIVE_DIRECT_DATASET' ELSE 'NATIVE_STORED_DATASET' END AS target_status
    FROM verified v
    WHERE v.object_type='DATASET' AND v.document->>'definition_state'='CATALOG_SNAPSHOT_NOT_FULL_DEFINITION'
        AND ((v.source_kind='RELATION' AND v.connector_type IN ('sqlserver','postgresql'))
             OR (v.source_kind='COLLECTION' AND v.connector_type='typesense' AND v.access_mode='DIRECT')
             OR (v.source_kind='QUERY' AND v.access_mode='STORED' AND v.access_reverified
                 AND v.source_payload#>'{pdp,active}'='false'::jsonb
                 AND v.source_payload#>>'{bounded_query,dialect}'=v.connector_type
                 AND encode(public.digest(convert_to(v.query_text,'UTF8'),'sha256'),'hex')=v.source_payload->>'query_text_digest'))
),
pipeline_versions AS (
    SELECT v.object_type,v.object_id,v.source_version,v.fingerprint,'NATIVE_DRAFT'::text AS target_status,
        v.access_reverified,v.source_version+1 AS version,v.source_version AS beam_version,
        v.document->'definition' AS definition,v.source_payload->>'native_graph'='SUPPORTED_GRAPH' AS executable
    FROM verified v
    WHERE v.object_type='PIPELINE' AND v.document->>'definition_state'='CURRENT_DEFINITION_NOT_HISTORY'
        AND v.source_payload->>'source_version'=v.source_version::text
        AND v.source_payload->>'native_graph' IN ('SUPPORTED_GRAPH','DRAFT')
    UNION ALL
    SELECT v.object_type,v.object_id,v.source_version,v.fingerprint,'NATIVE_DRAFT',
        v.access_reverified,history.key::integer,history.key::integer,history.value,
        coalesce(v.source_payload->'supported_pinned_versions' @> jsonb_build_array(history.key),false)
    FROM verified v
    CROSS JOIN LATERAL jsonb_each(coalesce(v.source_payload->'pinned_revisions','{}')) AS history
    WHERE v.object_type='PIPELINE' AND v.document->>'definition_state'='CURRENT_DEFINITION_NOT_HISTORY'
        AND v.source_payload->>'source_version'=v.source_version::text
        AND v.source_payload->>'native_graph' IN ('SUPPORTED_GRAPH','DRAFT')
        AND CASE WHEN history.key ~ '^[1-9][0-9]{0,8}$' THEN history.key::integer < v.source_version ELSE false END
)
SELECT d.object_type,d.object_id,d.source_version,d.fingerprint,d.target_status,d.access_reverified,
    jsonb_build_object((d.source_version+1)::text,
        jsonb_build_object('source','POSTGRES_NATIVE','source_version',d.source_version+1,
            'beam_source_version',d.source_version,'description',coalesce(d.source_payload->>'description',''),
            'definition_state',CASE WHEN d.access_mode='DIRECT' THEN 'NATIVE_DIRECT_SOURCE' ELSE 'NATIVE_STORED_INGEST' END)
        || CASE WHEN d.access_mode='STORED' THEN jsonb_build_object('definition',jsonb_build_object(
            'nodes','[
                {"id":"input","type":"pipeline","position":{"x":0,"y":0},"data":{"label":"Input Dataset"}},
                {"id":"output","type":"pipeline","position":{"x":300,"y":0},"data":{"label":"Output Dataset"}}
            ]'::jsonb,'edges','[{"id":"edge","source":"input","target":"output"}]'::jsonb,'graph',jsonb_build_object(
                'sources',jsonb_build_array(jsonb_build_object('id','input','kind','dataset','dataset_id',d.object_id)),
                'nodes','[]'::jsonb,'outputs',jsonb_build_array(jsonb_build_object(
                    'id','output','name',d.object_name,'input','{"node":"input","port":"main"}'::jsonb)))))
        ELSE '{}'::jsonb END
        || CASE WHEN d.source_kind='QUERY' THEN jsonb_build_object('bounded_query',d.source_payload->'bounded_query',
            'query_text_digest',d.source_payload->>'query_text_digest') ELSE '{}'::jsonb END) AS revisions
FROM datasets d
WHERE lower(d.original->>'dataset_id')=d.object_id::text AND lower(d.original->>'connection_id')=d.connection_id::text
    AND d.original->>'access_mode'=d.access_mode
    AND (CASE WHEN d.source_kind='QUERY' THEN lower(d.original->>'source_schema')='__coreanalytics_query__'
        AND lower(d.original->>'source_name')=d.object_id::text
        ELSE d.original->>'source_schema'=d.source_schema AND d.original->>'source_name'=d.source_name
            AND d.original->>'source_type'=d.source_type END)
UNION ALL
SELECT p.object_type,p.object_id,p.source_version,p.fingerprint,p.target_status,p.access_reverified,
    jsonb_object_agg(p.version::text,jsonb_build_object('source','POSTGRES_NATIVE','source_version',p.version,
        'beam_source_version',p.beam_version,'definition_state',
        CASE WHEN p.executable THEN 'NATIVE_EXECUTABLE' ELSE 'NATIVE_DRAFT' END,
        'definition',p.definition))
FROM pipeline_versions p
GROUP BY p.object_type,p.object_id,p.source_version,p.fingerprint,p.target_status,p.access_reverified;
