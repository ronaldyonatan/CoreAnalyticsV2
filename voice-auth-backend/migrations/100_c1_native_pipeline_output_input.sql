-- Stage 2: reusable immutable native Pipeline Output snapshots.
-- No external writes, no modifications to existing Parquet output publication.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '60s';
DO $preflight$ BEGIN
 IF current_database() <> 'coreanalytics' OR session_user <> 'postgres' THEN
  RAISE EXCEPTION 'Stage 2 requires local coreanalytics database administrator';
 END IF;
END $preflight$;
CREATE TABLE IF NOT EXISTS ca_studio.pipeline_output_source_snapshot (
    run_id uuid NOT NULL REFERENCES ca_studio.job_run(run_id),
    output_version_id uuid NOT NULL REFERENCES ca_studio.pipeline_output(output_version_id),
    lease_generation bigint NOT NULL,
    authorization_token text NOT NULL CHECK (authorization_token ~ '^[0-9a-f]{64}$'),
    PRIMARY KEY(run_id,output_version_id)
);
REVOKE ALL ON ca_studio.pipeline_output_source_snapshot FROM PUBLIC,coreanalytics_app,coreanalytics_pipeline_worker;

-- Never expose credentials, paths or tokens through the catalog. This internal
-- function verifies the immutable output and recursively checks every ancestor.
-- OWNER/ADMIN batch policy, protected and imported outputs fail closed.
CREATE OR REPLACE FUNCTION ca_studio.c1_pipeline_output_input_context(p_actor uuid,p_output uuid,p_seen uuid[])
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $output_context$
DECLARE
 r record; src jsonb; dep uuid; ctx jsonb; producer_ctx jsonb; pin record;
 ancestry uuid[]; tokens jsonb := '[]'; signing_key bytea; snap jsonb; token text;
BEGIN
 IF p_actor IS NULL OR p_output IS NULL OR p_seen IS NULL OR cardinality(p_seen)>=6 THEN RETURN NULL; END IF;
 SELECT o.*,j.object_id AS pipeline_id,j.pipeline_version,j.requested_by,j.lease_generation,
        j.result_manifest,d.document#>'{definition,graph}' AS graph,c.current_version AS current_pipeline_version,
        own.owner_user_id
 INTO r FROM ca_studio.pipeline_output o
 JOIN ca_studio.job_run j ON j.run_id=o.run_id AND j.object_type='PIPELINE' AND j.run_status='SUCCEEDED'
 JOIN ca_studio.object_catalog c ON c.object_type='PIPELINE' AND c.object_id=j.object_id AND c.object_status='NATIVE_DRAFT'
 JOIN ca_studio.object_owner own ON own.object_type='PIPELINE' AND own.object_id=j.object_id
 JOIN ca_studio.object_document d ON (d.object_type,d.object_id,d.version)=(j.object_type,j.object_id,j.pipeline_version)
 JOIN ca_identity.user_account actor ON actor.user_id=p_actor AND actor.is_active AND NOT actor.is_locked
 WHERE o.output_version_id=p_output AND d.document->>'source'='POSTGRES_NATIVE'
   AND d.document->>'definition_state'='NATIVE_EXECUTABLE'
   AND (own.owner_user_id=p_actor OR EXISTS (
     SELECT 1 FROM ca_identity.user_group_member gm JOIN ca_identity.user_group g ON g.group_id=gm.group_id AND g.is_active
     JOIN ca_studio.object_admin_group ag ON ag.group_id=g.group_id WHERE gm.user_id=p_actor))
   AND EXISTS (SELECT 1 FROM ca_identity.user_group_member gm JOIN ca_identity.user_group g ON g.group_id=gm.group_id AND g.is_active
     JOIN ca_identity.group_menu_access ma ON ma.group_id=g.group_id AND ma.can_view
     JOIN ca_identity.menu mn ON mn.menu_id=ma.menu_id AND mn.is_active
     WHERE gm.user_id=p_actor AND mn.menu_code='DATA_STUDIO');
 IF NOT FOUND OR EXISTS (SELECT 1 FROM ca_studio.object_catalog x WHERE x.object_type='DATASET' AND x.object_id=p_output) THEN RETURN NULL; END IF;
 IF r.pipeline_id=ANY(p_seen) OR r.pipeline_version IS NULL OR r.pipeline_version<1
    OR r.storage_path !~ ('^'||r.run_id::text||'/output-[0-5]$')
    OR r.row_count NOT BETWEEN 0 AND 999999999999999999
    OR r.schema_json->>'type' IS DISTINCT FROM 'struct'
    OR jsonb_typeof(r.schema_json->'fields') IS DISTINCT FROM 'array'
    OR jsonb_typeof(r.graph->'sources') IS DISTINCT FROM 'array'
    OR jsonb_array_length(r.graph->'sources') NOT BETWEEN 1 AND 4
    OR jsonb_typeof(r.graph->'outputs') IS DISTINCT FROM 'array'
    OR jsonb_typeof(r.result_manifest->'outputs') IS DISTINCT FROM 'array'
    OR EXISTS (SELECT 1 FROM jsonb_array_elements(r.graph->'outputs') v WHERE v ? 'destination')
    OR EXISTS (SELECT 1 FROM ca_studio.pipeline_source_snapshot s WHERE s.run_id=r.run_id AND s.protected)
 THEN RETURN NULL; END IF;
 IF NOT EXISTS (SELECT 1 FROM jsonb_array_elements(r.graph->'outputs') v WHERE v->>'id'=r.output_node_id AND v->>'name'=r.output_name)
    OR NOT EXISTS (SELECT 1 FROM jsonb_array_elements(r.result_manifest->'outputs') WITH ORDINALITY AS m(v,ord)
      WHERE v->>'id'=r.output_node_id AND v->>'name'=r.output_name AND v->>'path'=r.storage_path
        AND r.storage_path=r.run_id::text||'/output-'||(ord-1)::text
        AND v->'row_count'=to_jsonb(r.row_count) AND v->'schema'=r.schema_json)
 THEN RETURN NULL; END IF;
 ancestry := array_append(p_seen,r.pipeline_id);
 FOR src IN SELECT value FROM jsonb_array_elements(r.graph->'sources') LOOP
   IF src->>'kind'='fixed' THEN CONTINUE; END IF;
   IF src->>'kind' IS DISTINCT FROM 'dataset' THEN RETURN NULL; END IF;
   dep := (src->>'dataset_id')::uuid;
   IF dep IS NULL THEN RETURN NULL; END IF;
   IF EXISTS (SELECT 1 FROM ca_studio.pipeline_output o WHERE o.output_version_id=dep) THEN
     SELECT * INTO pin FROM ca_studio.pipeline_output_source_snapshot s WHERE s.run_id=r.run_id AND s.output_version_id=dep;
     IF NOT FOUND OR pin.lease_generation IS DISTINCT FROM r.lease_generation THEN RETURN NULL; END IF;
     ctx := ca_studio.c1_pipeline_output_input_context(p_actor,dep,ancestry);
     -- Revalidate original producing actor's pin as well; ancestry is only a
     -- cycle guard and does not alter the authorization token.
     IF r.requested_by=p_actor THEN producer_ctx:=ctx;
     ELSE producer_ctx:=ca_studio.c1_pipeline_output_input_context(r.requested_by,dep,ancestry); END IF;
   ELSE
     SELECT * INTO pin FROM ca_studio.pipeline_source_snapshot s WHERE s.run_id=r.run_id AND s.dataset_id=dep;
     IF NOT FOUND OR pin.protected OR pin.lease_generation IS DISTINCT FROM r.lease_generation THEN RETURN NULL; END IF;
     IF EXISTS (SELECT 1 FROM ca_studio.native_dataset_archive a WHERE a.dataset_id=dep) THEN RETURN NULL; END IF;
     ctx := ca_studio.c1_pipeline_input_context(p_actor,dep,false);
     IF r.requested_by=p_actor THEN producer_ctx:=ctx;
     ELSE producer_ctx:=ca_studio.c1_pipeline_input_context(r.requested_by,dep,false); END IF;
   END IF;
   IF ctx IS NULL OR producer_ctx IS NULL OR ctx->>'row_policy_enabled' IS DISTINCT FROM 'false'
      OR producer_ctx->>'row_policy_enabled' IS DISTINCT FROM 'false'
      OR pin.authorization_token IS DISTINCT FROM producer_ctx->>'authorization_token' THEN RETURN NULL; END IF;
   tokens := tokens || jsonb_build_array(jsonb_build_array(dep,ctx->>'authorization_token'));
 END LOOP;
 SELECT secret INTO signing_key FROM ca_studio_preview.signing_secret WHERE singleton=1;
 IF signing_key IS NULL THEN RETURN NULL; END IF;
 snap:=jsonb_build_object('run_id',r.run_id,'output_version_id',r.output_version_id,'output_node_id',r.output_node_id,
      'row_count',r.row_count,'schema_json',r.schema_json::text);
 token:=encode(public.hmac(convert_to(jsonb_build_array('pipeline-output-source-v1',p_actor,r.pipeline_id,r.owner_user_id,
     r.pipeline_version,snap,r.storage_path,tokens)::text,'UTF8'),signing_key,'sha256'),'hex');
 RETURN jsonb_build_object('object_status','NATIVE_PIPELINE_OUTPUT','access_mode','PARQUET','source_kind','PARQUET',
     'row_policy_enabled',false,'restriction',jsonb_build_object('protected',false),'dataset_version',r.pipeline_version,
     'snapshot',snap,'storage_path',r.storage_path,'authorization_token',token);
EXCEPTION WHEN data_exception THEN RETURN NULL;
END $output_context$;
REVOKE ALL ON FUNCTION ca_studio.c1_pipeline_output_input_context(uuid,uuid,uuid[]) FROM PUBLIC,coreanalytics_app,coreanalytics_pipeline_worker;

CREATE OR REPLACE FUNCTION ca_studio.c1_pipeline_output_dependencies_ready(p_actor uuid,p_pipeline uuid,p_graph jsonb)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $dependency$
DECLARE src jsonb; dep uuid;
BEGIN
 IF p_pipeline IS NULL OR jsonb_typeof(p_graph->'sources') IS DISTINCT FROM 'array' THEN RETURN false; END IF;
 FOR src IN SELECT value FROM jsonb_array_elements(p_graph->'sources') LOOP
   IF src->>'kind' IS DISTINCT FROM 'dataset' THEN CONTINUE; END IF;
   dep := (src->>'dataset_id')::uuid;
   IF EXISTS (SELECT 1 FROM ca_studio.pipeline_output o WHERE o.output_version_id=dep) THEN
      IF ca_studio.c1_pipeline_output_input_context(p_actor,dep,ARRAY[p_pipeline]) IS NULL THEN RETURN false; END IF;
   END IF;
 END LOOP;
 RETURN true;
EXCEPTION WHEN data_exception THEN RETURN false;
END $dependency$;
REVOKE ALL ON FUNCTION ca_studio.c1_pipeline_output_dependencies_ready(uuid,uuid,jsonb) FROM PUBLIC,coreanalytics_app,coreanalytics_pipeline_worker;

DO $guard$
DECLARE actual text;
BEGIN
 SELECT prosrc INTO actual FROM pg_proc WHERE oid='ca_studio.c1_pipeline_input_context(uuid,uuid,boolean)'::regprocedure AND prosecdef;
 IF actual = $newbody$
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
    IF p_ingest IS FALSE AND EXISTS (SELECT 1 FROM ca_studio.pipeline_output o WHERE o.output_version_id=p_dataset) THEN
        -- Reject ambiguous identifiers instead of silently switching source kind.
        IF EXISTS (SELECT 1 FROM ca_studio.object_catalog c WHERE c.object_type='DATASET' AND c.object_id=p_dataset) THEN RETURN NULL; END IF;
        RETURN ca_studio.c1_pipeline_output_input_context(p_actor,p_dataset,ARRAY[]::uuid[]);
    END IF;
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
 IF actual IS DISTINCT FROM $oldbody$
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
$oldbody$ THEN RAISE EXCEPTION 'Unexpected baseline: c1_pipeline_input_context; Stage 2 rolled back'; END IF;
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
    IF p_ingest IS FALSE AND EXISTS (SELECT 1 FROM ca_studio.pipeline_output o WHERE o.output_version_id=p_dataset) THEN
        -- Reject ambiguous identifiers instead of silently switching source kind.
        IF EXISTS (SELECT 1 FROM ca_studio.object_catalog c WHERE c.object_type='DATASET' AND c.object_id=p_dataset) THEN RETURN NULL; END IF;
        RETURN ca_studio.c1_pipeline_output_input_context(p_actor,p_dataset,ARRAY[]::uuid[]);
    END IF;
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
END $guard$;

DO $guard$
DECLARE actual text;
BEGIN
 SELECT prosrc INTO actual FROM pg_proc WHERE oid='ca_studio.c1_pipeline_direct_source(uuid,uuid,bigint,uuid)'::regprocedure AND prosecdef;
 IF actual = $newbody$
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
    IF input->>'object_status'='NATIVE_PIPELINE_OUTPUT' THEN
        IF ingest THEN RETURN denied; END IF;
        INSERT INTO ca_studio.pipeline_output_source_snapshot(run_id,output_version_id,lease_generation,authorization_token)
            VALUES(p_run,p_dataset,p_generation,input->>'authorization_token') ON CONFLICT DO NOTHING;
        IF NOT EXISTS (SELECT 1 FROM ca_studio.pipeline_output_source_snapshot s WHERE s.run_id=p_run AND s.output_version_id=p_dataset
             AND s.lease_generation=p_generation AND s.authorization_token=input->>'authorization_token') THEN RETURN denied; END IF;
        RETURN jsonb_build_object('success',true,'data',input);
    END IF;
    INSERT INTO ca_studio.pipeline_source_snapshot(run_id,dataset_id,lease_generation,protected,authorization_token)
        VALUES(p_run,p_dataset,p_generation,(input->>'row_policy_enabled')::boolean,input->>'authorization_token')
    ON CONFLICT DO NOTHING;
    SELECT * INTO snapshot FROM ca_studio.pipeline_source_snapshot WHERE run_id=p_run AND dataset_id=p_dataset;
    IF snapshot.lease_generation IS DISTINCT FROM p_generation OR
        snapshot.authorization_token IS DISTINCT FROM input->>'authorization_token' THEN RETURN denied; END IF;
    RETURN jsonb_build_object('success',true,'data',input);
EXCEPTION WHEN data_exception THEN RETURN denied;
END
$newbody$ THEN RETURN; END IF;
 IF actual IS DISTINCT FROM $oldbody$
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
$oldbody$ THEN RAISE EXCEPTION 'Unexpected baseline: c1_pipeline_direct_source; Stage 2 rolled back'; END IF;
 EXECUTE $definition$CREATE OR REPLACE FUNCTION ca_studio.c1_pipeline_direct_source(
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
    IF input->>'object_status'='NATIVE_PIPELINE_OUTPUT' THEN
        IF ingest THEN RETURN denied; END IF;
        INSERT INTO ca_studio.pipeline_output_source_snapshot(run_id,output_version_id,lease_generation,authorization_token)
            VALUES(p_run,p_dataset,p_generation,input->>'authorization_token') ON CONFLICT DO NOTHING;
        IF NOT EXISTS (SELECT 1 FROM ca_studio.pipeline_output_source_snapshot s WHERE s.run_id=p_run AND s.output_version_id=p_dataset
             AND s.lease_generation=p_generation AND s.authorization_token=input->>'authorization_token') THEN RETURN denied; END IF;
        RETURN jsonb_build_object('success',true,'data',input);
    END IF;
    INSERT INTO ca_studio.pipeline_source_snapshot(run_id,dataset_id,lease_generation,protected,authorization_token)
        VALUES(p_run,p_dataset,p_generation,(input->>'row_policy_enabled')::boolean,input->>'authorization_token')
    ON CONFLICT DO NOTHING;
    SELECT * INTO snapshot FROM ca_studio.pipeline_source_snapshot WHERE run_id=p_run AND dataset_id=p_dataset;
    IF snapshot.lease_generation IS DISTINCT FROM p_generation OR
        snapshot.authorization_token IS DISTINCT FROM input->>'authorization_token' THEN RETURN denied; END IF;
    RETURN jsonb_build_object('success',true,'data',input);
EXCEPTION WHEN data_exception THEN RETURN denied;
END
$source$;$definition$;
END $guard$;

DO $guard$
DECLARE actual text;
BEGIN
 SELECT prosrc INTO actual FROM pg_proc WHERE oid='ca_studio.c1_pipeline_bound_inputs_current(uuid,bigint)'::regprocedure AND prosecdef;
 IF actual = $newbody$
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
        context := ca_studio.c1_pipeline_input_context(actor,identifier,ingest);
        IF context->>'object_status'='NATIVE_PIPELINE_OUTPUT' THEN
            IF ingest OR NOT EXISTS (SELECT 1 FROM ca_studio.pipeline_output_source_snapshot s
               WHERE s.run_id=p_run AND s.output_version_id=identifier AND s.lease_generation=p_generation
                 AND s.authorization_token=context->>'authorization_token') THEN RETURN false; END IF;
            CONTINUE;
        END IF;
        SELECT * INTO previous FROM ca_studio.pipeline_source_snapshot WHERE run_id=p_run AND dataset_id=identifier;
        IF context IS NULL OR previous.lease_generation IS DISTINCT FROM p_generation
            OR previous.authorization_token IS DISTINCT FROM context->>'authorization_token' THEN RETURN false; END IF;
    END LOOP;
    RETURN true;
EXCEPTION WHEN data_exception THEN RETURN false;
END
$newbody$ THEN RETURN; END IF;
 IF actual IS DISTINCT FROM $oldbody$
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
$oldbody$ THEN RAISE EXCEPTION 'Unexpected baseline: c1_pipeline_bound_inputs_current; Stage 2 rolled back'; END IF;
 EXECUTE $definition$CREATE OR REPLACE FUNCTION ca_studio.c1_pipeline_bound_inputs_current(p_run uuid,p_generation bigint)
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
        context := ca_studio.c1_pipeline_input_context(actor,identifier,ingest);
        IF context->>'object_status'='NATIVE_PIPELINE_OUTPUT' THEN
            IF ingest OR NOT EXISTS (SELECT 1 FROM ca_studio.pipeline_output_source_snapshot s
               WHERE s.run_id=p_run AND s.output_version_id=identifier AND s.lease_generation=p_generation
                 AND s.authorization_token=context->>'authorization_token') THEN RETURN false; END IF;
            CONTINUE;
        END IF;
        SELECT * INTO previous FROM ca_studio.pipeline_source_snapshot WHERE run_id=p_run AND dataset_id=identifier;
        IF context IS NULL OR previous.lease_generation IS DISTINCT FROM p_generation
            OR previous.authorization_token IS DISTINCT FROM context->>'authorization_token' THEN RETURN false; END IF;
    END LOOP;
    RETURN true;
EXCEPTION WHEN data_exception THEN RETURN false;
END
$bound$;$definition$;
END $guard$;

DO $guard$
DECLARE actual text;
BEGIN
 SELECT prosrc INTO actual FROM pg_proc WHERE oid='ca_studio.c1_native_pipeline_draft(uuid,uuid,bigint,uuid,text,text)'::regprocedure AND prosecdef;
 IF actual = $newbody$
DECLARE
    v_key bytea;
    v_context text;
    v_payload jsonb;
    v_action text;
    v_acl jsonb;
    v_role text;
    v_version integer;
    v_doc jsonb;
    v_status text;
    v_rows jsonb;
    v_name text;
    v_state text;
    v_now timestamptz := clock_timestamp();
    v_denied jsonb := '{"success":false,"code":"PIPELINE_ACCESS_DENIED"}';
BEGIN
    IF current_database()<>'coreanalytics' OR session_user<>'coreanalytics_app'
       OR p_actor IS NULL OR p_epoch IS NULL OR p_nonce IS NULL
       OR abs(extract(epoch FROM v_now)-p_epoch)>30 OR p_payload IS NULL
       OR octet_length(p_payload)>520000 OR p_signature IS NULL
       OR p_signature !~ '^[a-f0-9]{64}$' THEN RETURN v_denied; END IF;
    SELECT secret INTO v_key FROM ca_studio_preview.signing_secret WHERE singleton=1;
    v_context := p_actor::text||'|PIPELINE|'||coalesce(p_id::text,'*')||'|'||p_epoch||'|'||p_nonce;
    IF v_key IS NULL OR encode(public.hmac(convert_to('studio-pipeline-draft-v1|'||v_context||'|'||p_payload,'UTF8'),v_key,'sha256'),'hex') <> p_signature THEN RETURN v_denied; END IF;
    v_payload := p_payload::jsonb;
    v_action := v_payload->>'action';
    IF v_action='LIST' AND p_id IS NULL THEN
        v_acl := ca_studio.c1_native_preview_read(p_actor,'PIPELINE',NULL,p_epoch,p_nonce,
            encode(public.hmac(convert_to(v_context,'UTF8'),v_key,'sha256'),'hex'));
        IF (v_acl->>'success') IS DISTINCT FROM 'true' THEN RETURN v_denied; END IF;
        SELECT coalesce(jsonb_agg(jsonb_build_object('pipeline_id',c.object_id,'pipeline_name',c.object_name,
            'version',c.current_version,'updated_at',c.updated_at) ORDER BY c.updated_at DESC),'[]')
        INTO v_rows FROM jsonb_array_elements(v_acl->'data') visible
        JOIN ca_studio.object_catalog c ON c.object_type='PIPELINE' AND c.object_id=(visible->>'object_id')::uuid
        WHERE c.object_status='NATIVE_DRAFT';
        RETURN jsonb_build_object('success',true,'data',v_rows);
    ELSIF v_action='CREATE' THEN
        IF p_id IS NULL THEN RETURN v_denied; END IF;
        v_acl := ca_studio.c1_native_preview_read(p_actor,'PIPELINE',NULL,p_epoch,p_nonce,
            encode(public.hmac(convert_to(p_actor::text||'|PIPELINE|*|'||p_epoch||'|'||p_nonce,'UTF8'),v_key,'sha256'),'hex'));
        IF (v_acl->>'success') IS DISTINCT FROM 'true' THEN RETURN v_denied; END IF;
    ELSIF v_action IN ('GET','UPDATE') AND p_id IS NOT NULL THEN
        IF v_action='UPDATE' THEN
            PERFORM 1 FROM ca_studio.object_owner WHERE object_type='PIPELINE' AND object_id=p_id FOR UPDATE;
        END IF;
        v_acl := ca_studio.c1_native_preview_read(p_actor,'PIPELINE',p_id,p_epoch,p_nonce,
            encode(public.hmac(convert_to(v_context,'UTF8'),v_key,'sha256'),'hex'));
        v_role := v_acl#>>'{data,0,effective_role}';
        IF v_role IS NULL OR (v_action='UPDATE' AND v_role NOT IN ('OWNER','ADMIN','EDITOR')) THEN RETURN v_denied; END IF;
        SELECT current_version,object_status INTO v_version,v_status FROM ca_studio.object_catalog WHERE object_type='PIPELINE' AND object_id=p_id;
        IF v_status IS DISTINCT FROM 'NATIVE_DRAFT' THEN RETURN v_denied; END IF;
        IF v_action='GET' THEN
            SELECT document->'definition' INTO v_doc FROM ca_studio.object_document
            WHERE object_type='PIPELINE' AND object_id=p_id AND version=v_version;
            IF v_doc IS NULL THEN RETURN '{"success":false,"code":"PIPELINE_DEFINITION_UNAVAILABLE"}'; END IF;
            RETURN jsonb_build_object('success',true,'pipeline_id',p_id,'pipeline_name',(SELECT object_name FROM ca_studio.object_catalog WHERE object_type='PIPELINE' AND object_id=p_id),'version',v_version,'document',v_doc);
        END IF;
        IF v_version IS DISTINCT FROM (v_payload->>'expected_version')::integer THEN
            RETURN '{"success":false,"code":"PIPELINE_VERSION_CONFLICT"}';
        END IF;
    ELSE RETURN v_denied;
    END IF;
    v_name := btrim(v_payload->>'name');
    v_doc := v_payload->'document';
    IF coalesce(length(v_name),0) NOT BETWEEN 1 AND 150 OR jsonb_typeof(v_doc) IS DISTINCT FROM 'object'
       OR jsonb_typeof(v_doc->'nodes') IS DISTINCT FROM 'array'
       OR jsonb_typeof(v_doc->'edges') IS DISTINCT FROM 'array'
       OR NOT (v_doc ? 'graph') THEN
       RETURN '{"success":false,"code":"PIPELINE_INPUT_INVALID"}';
    END IF;
    v_state:='NATIVE_DRAFT';
    IF v_doc->'graph'<>'null'::jsonb THEN
        IF jsonb_typeof(v_doc->'graph') IS DISTINCT FROM 'object'
           OR jsonb_typeof(v_doc#>'{graph,sources}') IS DISTINCT FROM 'array'
           OR jsonb_typeof(v_doc#>'{graph,outputs}') IS DISTINCT FROM 'array'
           OR jsonb_array_length(v_doc#>'{graph,sources}')=0
           OR EXISTS (SELECT 1 FROM jsonb_array_elements(v_doc#>'{graph,sources}') source
                      WHERE source->>'kind' NOT IN ('fixed','dataset') OR source->>'kind' IS NULL OR (source->>'kind'='dataset' AND coalesce(source->>'dataset_id','') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'))
           OR EXISTS (SELECT 1 FROM jsonb_array_elements(v_doc#>'{graph,outputs}') output
                      WHERE output ? 'destination') THEN
            RETURN '{"success":false,"code":"PIPELINE_NATIVE_SOURCE_UNAVAILABLE"}';
        END IF;
        IF NOT ca_studio.c1_pipeline_output_dependencies_ready(p_actor,p_id,v_doc->'graph') THEN RETURN '{"success":false,"code":"PIPELINE_NATIVE_SOURCE_UNAVAILABLE"}'; END IF;
        v_state:='NATIVE_EXECUTABLE';
    END IF;
    v_now := clock_timestamp();
    IF abs(extract(epoch FROM v_now)-p_epoch)>30 THEN RETURN v_denied; END IF;
    INSERT INTO ca_studio.access_request_nonce VALUES(p_nonce,to_timestamp(p_epoch+31)) ON CONFLICT DO NOTHING;
    IF NOT FOUND THEN RETURN v_denied; END IF;
    DELETE FROM ca_studio.access_request_nonce WHERE nonce IN (
        SELECT nonce FROM ca_studio.access_request_nonce WHERE expires_at<v_now
        ORDER BY expires_at LIMIT 100 FOR UPDATE SKIP LOCKED
    );
    IF v_action='CREATE' THEN
        v_version:=1;
        INSERT INTO ca_studio.object_catalog(object_type,object_id,object_name,object_status,created_by)
        VALUES('PIPELINE',p_id,v_name,'NATIVE_DRAFT',p_actor);
        INSERT INTO ca_studio.object_owner(object_type,object_id,owner_user_id) VALUES('PIPELINE',p_id,p_actor);
    ELSE
        v_version:=v_version+1;
        UPDATE ca_studio.object_catalog SET object_name=v_name,current_version=v_version,updated_at=now()
        WHERE object_type='PIPELINE' AND object_id=p_id;
    END IF;
    INSERT INTO ca_studio.object_document(object_type,object_id,version,document,created_by)
    VALUES('PIPELINE',p_id,v_version,jsonb_build_object('source','POSTGRES_NATIVE',
        'definition_state',v_state,'source_version',v_version,'definition',v_doc),p_actor);
    INSERT INTO ca_studio.change_audit(actor_user_id,action,object_type,object_id,result_code)
    VALUES(p_actor,'PIPELINE_DRAFT_SAVE','PIPELINE',p_id,'OK');
    RETURN jsonb_build_object('success',true,'pipeline_id',p_id,'pipeline_name',v_name,'version',v_version);
END
$newbody$ THEN RETURN; END IF;
 IF actual IS DISTINCT FROM $oldbody$
DECLARE
    v_key bytea;
    v_context text;
    v_payload jsonb;
    v_action text;
    v_acl jsonb;
    v_role text;
    v_version integer;
    v_doc jsonb;
    v_status text;
    v_rows jsonb;
    v_name text;
    v_state text;
    v_now timestamptz := clock_timestamp();
    v_denied jsonb := '{"success":false,"code":"PIPELINE_ACCESS_DENIED"}';
BEGIN
    IF current_database()<>'coreanalytics' OR session_user<>'coreanalytics_app'
       OR p_actor IS NULL OR p_epoch IS NULL OR p_nonce IS NULL
       OR abs(extract(epoch FROM v_now)-p_epoch)>30 OR p_payload IS NULL
       OR octet_length(p_payload)>520000 OR p_signature IS NULL
       OR p_signature !~ '^[a-f0-9]{64}$' THEN RETURN v_denied; END IF;
    SELECT secret INTO v_key FROM ca_studio_preview.signing_secret WHERE singleton=1;
    v_context := p_actor::text||'|PIPELINE|'||coalesce(p_id::text,'*')||'|'||p_epoch||'|'||p_nonce;
    IF v_key IS NULL OR encode(public.hmac(convert_to('studio-pipeline-draft-v1|'||v_context||'|'||p_payload,'UTF8'),v_key,'sha256'),'hex') <> p_signature THEN RETURN v_denied; END IF;
    v_payload := p_payload::jsonb;
    v_action := v_payload->>'action';
    IF v_action='LIST' AND p_id IS NULL THEN
        v_acl := ca_studio.c1_native_preview_read(p_actor,'PIPELINE',NULL,p_epoch,p_nonce,
            encode(public.hmac(convert_to(v_context,'UTF8'),v_key,'sha256'),'hex'));
        IF (v_acl->>'success') IS DISTINCT FROM 'true' THEN RETURN v_denied; END IF;
        SELECT coalesce(jsonb_agg(jsonb_build_object('pipeline_id',c.object_id,'pipeline_name',c.object_name,
            'version',c.current_version,'updated_at',c.updated_at) ORDER BY c.updated_at DESC),'[]')
        INTO v_rows FROM jsonb_array_elements(v_acl->'data') visible
        JOIN ca_studio.object_catalog c ON c.object_type='PIPELINE' AND c.object_id=(visible->>'object_id')::uuid
        WHERE c.object_status='NATIVE_DRAFT';
        RETURN jsonb_build_object('success',true,'data',v_rows);
    ELSIF v_action='CREATE' THEN
        IF p_id IS NULL THEN RETURN v_denied; END IF;
        v_acl := ca_studio.c1_native_preview_read(p_actor,'PIPELINE',NULL,p_epoch,p_nonce,
            encode(public.hmac(convert_to(p_actor::text||'|PIPELINE|*|'||p_epoch||'|'||p_nonce,'UTF8'),v_key,'sha256'),'hex'));
        IF (v_acl->>'success') IS DISTINCT FROM 'true' THEN RETURN v_denied; END IF;
    ELSIF v_action IN ('GET','UPDATE') AND p_id IS NOT NULL THEN
        IF v_action='UPDATE' THEN
            PERFORM 1 FROM ca_studio.object_owner WHERE object_type='PIPELINE' AND object_id=p_id FOR UPDATE;
        END IF;
        v_acl := ca_studio.c1_native_preview_read(p_actor,'PIPELINE',p_id,p_epoch,p_nonce,
            encode(public.hmac(convert_to(v_context,'UTF8'),v_key,'sha256'),'hex'));
        v_role := v_acl#>>'{data,0,effective_role}';
        IF v_role IS NULL OR (v_action='UPDATE' AND v_role NOT IN ('OWNER','ADMIN','EDITOR')) THEN RETURN v_denied; END IF;
        SELECT current_version,object_status INTO v_version,v_status FROM ca_studio.object_catalog WHERE object_type='PIPELINE' AND object_id=p_id;
        IF v_status IS DISTINCT FROM 'NATIVE_DRAFT' THEN RETURN v_denied; END IF;
        IF v_action='GET' THEN
            SELECT document->'definition' INTO v_doc FROM ca_studio.object_document
            WHERE object_type='PIPELINE' AND object_id=p_id AND version=v_version;
            IF v_doc IS NULL THEN RETURN '{"success":false,"code":"PIPELINE_DEFINITION_UNAVAILABLE"}'; END IF;
            RETURN jsonb_build_object('success',true,'pipeline_id',p_id,'pipeline_name',(SELECT object_name FROM ca_studio.object_catalog WHERE object_type='PIPELINE' AND object_id=p_id),'version',v_version,'document',v_doc);
        END IF;
        IF v_version IS DISTINCT FROM (v_payload->>'expected_version')::integer THEN
            RETURN '{"success":false,"code":"PIPELINE_VERSION_CONFLICT"}';
        END IF;
    ELSE RETURN v_denied;
    END IF;
    v_name := btrim(v_payload->>'name');
    v_doc := v_payload->'document';
    IF coalesce(length(v_name),0) NOT BETWEEN 1 AND 150 OR jsonb_typeof(v_doc) IS DISTINCT FROM 'object'
       OR jsonb_typeof(v_doc->'nodes') IS DISTINCT FROM 'array'
       OR jsonb_typeof(v_doc->'edges') IS DISTINCT FROM 'array'
       OR NOT (v_doc ? 'graph') THEN
       RETURN '{"success":false,"code":"PIPELINE_INPUT_INVALID"}';
    END IF;
    v_state:='NATIVE_DRAFT';
    IF v_doc->'graph'<>'null'::jsonb THEN
        IF jsonb_typeof(v_doc->'graph') IS DISTINCT FROM 'object'
           OR jsonb_typeof(v_doc#>'{graph,sources}') IS DISTINCT FROM 'array'
           OR jsonb_typeof(v_doc#>'{graph,outputs}') IS DISTINCT FROM 'array'
           OR jsonb_array_length(v_doc#>'{graph,sources}')=0
           OR EXISTS (SELECT 1 FROM jsonb_array_elements(v_doc#>'{graph,sources}') source
                      WHERE source->>'kind' NOT IN ('fixed','dataset') OR source->>'kind' IS NULL OR (source->>'kind'='dataset' AND coalesce(source->>'dataset_id','') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'))
           OR EXISTS (SELECT 1 FROM jsonb_array_elements(v_doc#>'{graph,outputs}') output
                      WHERE output ? 'destination') THEN
            RETURN '{"success":false,"code":"PIPELINE_NATIVE_SOURCE_UNAVAILABLE"}';
        END IF;
        v_state:='NATIVE_EXECUTABLE';
    END IF;
    v_now := clock_timestamp();
    IF abs(extract(epoch FROM v_now)-p_epoch)>30 THEN RETURN v_denied; END IF;
    INSERT INTO ca_studio.access_request_nonce VALUES(p_nonce,to_timestamp(p_epoch+31)) ON CONFLICT DO NOTHING;
    IF NOT FOUND THEN RETURN v_denied; END IF;
    DELETE FROM ca_studio.access_request_nonce WHERE nonce IN (
        SELECT nonce FROM ca_studio.access_request_nonce WHERE expires_at<v_now
        ORDER BY expires_at LIMIT 100 FOR UPDATE SKIP LOCKED
    );
    IF v_action='CREATE' THEN
        v_version:=1;
        INSERT INTO ca_studio.object_catalog(object_type,object_id,object_name,object_status,created_by)
        VALUES('PIPELINE',p_id,v_name,'NATIVE_DRAFT',p_actor);
        INSERT INTO ca_studio.object_owner(object_type,object_id,owner_user_id) VALUES('PIPELINE',p_id,p_actor);
    ELSE
        v_version:=v_version+1;
        UPDATE ca_studio.object_catalog SET object_name=v_name,current_version=v_version,updated_at=now()
        WHERE object_type='PIPELINE' AND object_id=p_id;
    END IF;
    INSERT INTO ca_studio.object_document(object_type,object_id,version,document,created_by)
    VALUES('PIPELINE',p_id,v_version,jsonb_build_object('source','POSTGRES_NATIVE',
        'definition_state',v_state,'source_version',v_version,'definition',v_doc),p_actor);
    INSERT INTO ca_studio.change_audit(actor_user_id,action,object_type,object_id,result_code)
    VALUES(p_actor,'PIPELINE_DRAFT_SAVE','PIPELINE',p_id,'OK');
    RETURN jsonb_build_object('success',true,'pipeline_id',p_id,'pipeline_name',v_name,'version',v_version);
END
$oldbody$ THEN RAISE EXCEPTION 'Unexpected baseline: c1_native_pipeline_draft; Stage 2 rolled back'; END IF;
 EXECUTE $definition$CREATE OR REPLACE FUNCTION ca_studio.c1_native_pipeline_draft(
    p_actor uuid, p_id uuid, p_epoch bigint, p_nonce uuid,
    p_payload text, p_signature text
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $pipeline$
DECLARE
    v_key bytea;
    v_context text;
    v_payload jsonb;
    v_action text;
    v_acl jsonb;
    v_role text;
    v_version integer;
    v_doc jsonb;
    v_status text;
    v_rows jsonb;
    v_name text;
    v_state text;
    v_now timestamptz := clock_timestamp();
    v_denied jsonb := '{"success":false,"code":"PIPELINE_ACCESS_DENIED"}';
BEGIN
    IF current_database()<>'coreanalytics' OR session_user<>'coreanalytics_app'
       OR p_actor IS NULL OR p_epoch IS NULL OR p_nonce IS NULL
       OR abs(extract(epoch FROM v_now)-p_epoch)>30 OR p_payload IS NULL
       OR octet_length(p_payload)>520000 OR p_signature IS NULL
       OR p_signature !~ '^[a-f0-9]{64}$' THEN RETURN v_denied; END IF;
    SELECT secret INTO v_key FROM ca_studio_preview.signing_secret WHERE singleton=1;
    v_context := p_actor::text||'|PIPELINE|'||coalesce(p_id::text,'*')||'|'||p_epoch||'|'||p_nonce;
    IF v_key IS NULL OR encode(public.hmac(convert_to('studio-pipeline-draft-v1|'||v_context||'|'||p_payload,'UTF8'),v_key,'sha256'),'hex') <> p_signature THEN RETURN v_denied; END IF;
    v_payload := p_payload::jsonb;
    v_action := v_payload->>'action';
    IF v_action='LIST' AND p_id IS NULL THEN
        v_acl := ca_studio.c1_native_preview_read(p_actor,'PIPELINE',NULL,p_epoch,p_nonce,
            encode(public.hmac(convert_to(v_context,'UTF8'),v_key,'sha256'),'hex'));
        IF (v_acl->>'success') IS DISTINCT FROM 'true' THEN RETURN v_denied; END IF;
        SELECT coalesce(jsonb_agg(jsonb_build_object('pipeline_id',c.object_id,'pipeline_name',c.object_name,
            'version',c.current_version,'updated_at',c.updated_at) ORDER BY c.updated_at DESC),'[]')
        INTO v_rows FROM jsonb_array_elements(v_acl->'data') visible
        JOIN ca_studio.object_catalog c ON c.object_type='PIPELINE' AND c.object_id=(visible->>'object_id')::uuid
        WHERE c.object_status='NATIVE_DRAFT';
        RETURN jsonb_build_object('success',true,'data',v_rows);
    ELSIF v_action='CREATE' THEN
        IF p_id IS NULL THEN RETURN v_denied; END IF;
        v_acl := ca_studio.c1_native_preview_read(p_actor,'PIPELINE',NULL,p_epoch,p_nonce,
            encode(public.hmac(convert_to(p_actor::text||'|PIPELINE|*|'||p_epoch||'|'||p_nonce,'UTF8'),v_key,'sha256'),'hex'));
        IF (v_acl->>'success') IS DISTINCT FROM 'true' THEN RETURN v_denied; END IF;
    ELSIF v_action IN ('GET','UPDATE') AND p_id IS NOT NULL THEN
        IF v_action='UPDATE' THEN
            PERFORM 1 FROM ca_studio.object_owner WHERE object_type='PIPELINE' AND object_id=p_id FOR UPDATE;
        END IF;
        v_acl := ca_studio.c1_native_preview_read(p_actor,'PIPELINE',p_id,p_epoch,p_nonce,
            encode(public.hmac(convert_to(v_context,'UTF8'),v_key,'sha256'),'hex'));
        v_role := v_acl#>>'{data,0,effective_role}';
        IF v_role IS NULL OR (v_action='UPDATE' AND v_role NOT IN ('OWNER','ADMIN','EDITOR')) THEN RETURN v_denied; END IF;
        SELECT current_version,object_status INTO v_version,v_status FROM ca_studio.object_catalog WHERE object_type='PIPELINE' AND object_id=p_id;
        IF v_status IS DISTINCT FROM 'NATIVE_DRAFT' THEN RETURN v_denied; END IF;
        IF v_action='GET' THEN
            SELECT document->'definition' INTO v_doc FROM ca_studio.object_document
            WHERE object_type='PIPELINE' AND object_id=p_id AND version=v_version;
            IF v_doc IS NULL THEN RETURN '{"success":false,"code":"PIPELINE_DEFINITION_UNAVAILABLE"}'; END IF;
            RETURN jsonb_build_object('success',true,'pipeline_id',p_id,'pipeline_name',(SELECT object_name FROM ca_studio.object_catalog WHERE object_type='PIPELINE' AND object_id=p_id),'version',v_version,'document',v_doc);
        END IF;
        IF v_version IS DISTINCT FROM (v_payload->>'expected_version')::integer THEN
            RETURN '{"success":false,"code":"PIPELINE_VERSION_CONFLICT"}';
        END IF;
    ELSE RETURN v_denied;
    END IF;
    v_name := btrim(v_payload->>'name');
    v_doc := v_payload->'document';
    IF coalesce(length(v_name),0) NOT BETWEEN 1 AND 150 OR jsonb_typeof(v_doc) IS DISTINCT FROM 'object'
       OR jsonb_typeof(v_doc->'nodes') IS DISTINCT FROM 'array'
       OR jsonb_typeof(v_doc->'edges') IS DISTINCT FROM 'array'
       OR NOT (v_doc ? 'graph') THEN
       RETURN '{"success":false,"code":"PIPELINE_INPUT_INVALID"}';
    END IF;
    v_state:='NATIVE_DRAFT';
    IF v_doc->'graph'<>'null'::jsonb THEN
        IF jsonb_typeof(v_doc->'graph') IS DISTINCT FROM 'object'
           OR jsonb_typeof(v_doc#>'{graph,sources}') IS DISTINCT FROM 'array'
           OR jsonb_typeof(v_doc#>'{graph,outputs}') IS DISTINCT FROM 'array'
           OR jsonb_array_length(v_doc#>'{graph,sources}')=0
           OR EXISTS (SELECT 1 FROM jsonb_array_elements(v_doc#>'{graph,sources}') source
                      WHERE source->>'kind' NOT IN ('fixed','dataset') OR source->>'kind' IS NULL OR (source->>'kind'='dataset' AND coalesce(source->>'dataset_id','') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'))
           OR EXISTS (SELECT 1 FROM jsonb_array_elements(v_doc#>'{graph,outputs}') output
                      WHERE output ? 'destination') THEN
            RETURN '{"success":false,"code":"PIPELINE_NATIVE_SOURCE_UNAVAILABLE"}';
        END IF;
        IF NOT ca_studio.c1_pipeline_output_dependencies_ready(p_actor,p_id,v_doc->'graph') THEN RETURN '{"success":false,"code":"PIPELINE_NATIVE_SOURCE_UNAVAILABLE"}'; END IF;
        v_state:='NATIVE_EXECUTABLE';
    END IF;
    v_now := clock_timestamp();
    IF abs(extract(epoch FROM v_now)-p_epoch)>30 THEN RETURN v_denied; END IF;
    INSERT INTO ca_studio.access_request_nonce VALUES(p_nonce,to_timestamp(p_epoch+31)) ON CONFLICT DO NOTHING;
    IF NOT FOUND THEN RETURN v_denied; END IF;
    DELETE FROM ca_studio.access_request_nonce WHERE nonce IN (
        SELECT nonce FROM ca_studio.access_request_nonce WHERE expires_at<v_now
        ORDER BY expires_at LIMIT 100 FOR UPDATE SKIP LOCKED
    );
    IF v_action='CREATE' THEN
        v_version:=1;
        INSERT INTO ca_studio.object_catalog(object_type,object_id,object_name,object_status,created_by)
        VALUES('PIPELINE',p_id,v_name,'NATIVE_DRAFT',p_actor);
        INSERT INTO ca_studio.object_owner(object_type,object_id,owner_user_id) VALUES('PIPELINE',p_id,p_actor);
    ELSE
        v_version:=v_version+1;
        UPDATE ca_studio.object_catalog SET object_name=v_name,current_version=v_version,updated_at=now()
        WHERE object_type='PIPELINE' AND object_id=p_id;
    END IF;
    INSERT INTO ca_studio.object_document(object_type,object_id,version,document,created_by)
    VALUES('PIPELINE',p_id,v_version,jsonb_build_object('source','POSTGRES_NATIVE',
        'definition_state',v_state,'source_version',v_version,'definition',v_doc),p_actor);
    INSERT INTO ca_studio.change_audit(actor_user_id,action,object_type,object_id,result_code)
    VALUES(p_actor,'PIPELINE_DRAFT_SAVE','PIPELINE',p_id,'OK');
    RETURN jsonb_build_object('success',true,'pipeline_id',p_id,'pipeline_name',v_name,'version',v_version);
END
$pipeline$;$definition$;
END $guard$;

DO $guard$
DECLARE actual text;
BEGIN
 SELECT prosrc INTO actual FROM pg_proc WHERE oid='ca_studio.c1_native_pipeline_submit(uuid,uuid,integer,uuid,bigint,uuid,text)'::regprocedure AND prosecdef;
 IF actual = $newbody$
DECLARE
    v_key bytea;
    v_context text;
    v_acl jsonb;
    v_doc jsonb;
    v_existing ca_studio.job_run%ROWTYPE;
    v_run uuid;
    v_now timestamptz := clock_timestamp();
    v_denied jsonb := '{"success":false,"code":"PIPELINE_ACCESS_DENIED"}';
BEGIN
    IF current_database()<>'coreanalytics' OR session_user<>'coreanalytics_app'
       OR p_actor IS NULL OR p_pipeline IS NULL OR p_version IS NULL OR p_version<1
       OR p_request IS NULL OR p_epoch IS NULL OR p_nonce IS NULL
       OR abs(extract(epoch FROM v_now)-p_epoch)>30
       OR p_signature IS NULL OR p_signature !~ '^[a-f0-9]{64}$' THEN RETURN v_denied; END IF;
    SELECT secret INTO v_key FROM ca_studio_preview.signing_secret WHERE singleton=1;
    v_context:=p_actor||'|PIPELINE|'||p_pipeline||'|'||p_epoch||'|'||p_nonce;
    IF v_key IS NULL OR encode(public.hmac(convert_to('studio-pipeline-submit-v1|'||v_context||'|'||
       p_version||'|'||p_request,'UTF8'),v_key,'sha256'),'hex')<>p_signature THEN RETURN v_denied; END IF;
    PERFORM 1 FROM ca_studio.object_owner WHERE object_type='PIPELINE' AND object_id=p_pipeline FOR SHARE;
    v_acl:=ca_studio.c1_native_preview_read(p_actor,'PIPELINE',p_pipeline,p_epoch,p_nonce,
        encode(public.hmac(convert_to(v_context,'UTF8'),v_key,'sha256'),'hex'));
    IF coalesce(v_acl#>>'{data,0,effective_role}','') NOT IN ('OWNER','ADMIN','EDITOR') THEN RETURN v_denied; END IF;

    SELECT document->'definition' INTO v_doc FROM ca_studio.object_document
    WHERE object_type='PIPELINE' AND object_id=p_pipeline AND version=p_version
      AND document->>'source'='POSTGRES_NATIVE'
      AND document->>'definition_state'='NATIVE_EXECUTABLE';
    IF jsonb_typeof(v_doc->'graph') IS DISTINCT FROM 'object' THEN
        RETURN '{"success":false,"code":"PIPELINE_NOT_READY"}';
    END IF;
    IF NOT ca_studio.c1_pipeline_direct_sources_ready(p_actor,v_doc->'graph') OR NOT ca_studio.c1_pipeline_output_dependencies_ready(p_actor,p_pipeline,v_doc->'graph') THEN
        RETURN '{"success":false,"code":"PIPELINE_NATIVE_SOURCE_UNAVAILABLE"}';
    END IF;
    IF EXISTS (SELECT 1 FROM jsonb_array_elements(v_doc#>'{graph,outputs}') o WHERE o ? 'destination') THEN
        RETURN '{"success":false,"code":"PIPELINE_NATIVE_DESTINATION_UNAVAILABLE"}';
    END IF;
    PERFORM pg_advisory_xact_lock(hashtext(p_actor::text),hashtext(p_request::text));
    SELECT * INTO v_existing FROM ca_studio.job_run WHERE requested_by=p_actor AND request_id=p_request;
    IF FOUND THEN
        IF v_existing.object_type<>'PIPELINE' OR v_existing.object_id<>p_pipeline
           OR v_existing.pipeline_version IS DISTINCT FROM p_version THEN
            RETURN '{"success":false,"code":"PIPELINE_REQUEST_REUSED"}';
        END IF;
        RETURN jsonb_build_object('success',true,'run_id',v_existing.run_id,'status',v_existing.run_status);
    END IF;
    v_now:=clock_timestamp();
    IF abs(extract(epoch FROM v_now)-p_epoch)>30 THEN RETURN v_denied; END IF;
    INSERT INTO ca_studio.access_request_nonce VALUES(p_nonce,to_timestamp(p_epoch+31)) ON CONFLICT DO NOTHING;
    IF NOT FOUND THEN RETURN v_denied; END IF;
    v_run:=gen_random_uuid();
    INSERT INTO ca_studio.job_run(run_id,object_type,object_id,requested_by,run_status,request_id,pipeline_version)
    VALUES(v_run,'PIPELINE',p_pipeline,p_actor,'QUEUED',p_request,p_version);
    INSERT INTO ca_studio.change_audit(actor_user_id,action,object_type,object_id,result_code)
    VALUES(p_actor,'PIPELINE_SUBMIT','PIPELINE',p_pipeline,'QUEUED');
    RETURN jsonb_build_object('success',true,'run_id',v_run,'status','QUEUED');
END
$newbody$ THEN RETURN; END IF;
 IF actual IS DISTINCT FROM $oldbody$
DECLARE
    v_key bytea;
    v_context text;
    v_acl jsonb;
    v_doc jsonb;
    v_existing ca_studio.job_run%ROWTYPE;
    v_run uuid;
    v_now timestamptz := clock_timestamp();
    v_denied jsonb := '{"success":false,"code":"PIPELINE_ACCESS_DENIED"}';
BEGIN
    IF current_database()<>'coreanalytics' OR session_user<>'coreanalytics_app'
       OR p_actor IS NULL OR p_pipeline IS NULL OR p_version IS NULL OR p_version<1
       OR p_request IS NULL OR p_epoch IS NULL OR p_nonce IS NULL
       OR abs(extract(epoch FROM v_now)-p_epoch)>30
       OR p_signature IS NULL OR p_signature !~ '^[a-f0-9]{64}$' THEN RETURN v_denied; END IF;
    SELECT secret INTO v_key FROM ca_studio_preview.signing_secret WHERE singleton=1;
    v_context:=p_actor||'|PIPELINE|'||p_pipeline||'|'||p_epoch||'|'||p_nonce;
    IF v_key IS NULL OR encode(public.hmac(convert_to('studio-pipeline-submit-v1|'||v_context||'|'||
       p_version||'|'||p_request,'UTF8'),v_key,'sha256'),'hex')<>p_signature THEN RETURN v_denied; END IF;
    PERFORM 1 FROM ca_studio.object_owner WHERE object_type='PIPELINE' AND object_id=p_pipeline FOR SHARE;
    v_acl:=ca_studio.c1_native_preview_read(p_actor,'PIPELINE',p_pipeline,p_epoch,p_nonce,
        encode(public.hmac(convert_to(v_context,'UTF8'),v_key,'sha256'),'hex'));
    IF coalesce(v_acl#>>'{data,0,effective_role}','') NOT IN ('OWNER','ADMIN','EDITOR') THEN RETURN v_denied; END IF;

    SELECT document->'definition' INTO v_doc FROM ca_studio.object_document
    WHERE object_type='PIPELINE' AND object_id=p_pipeline AND version=p_version
      AND document->>'source'='POSTGRES_NATIVE'
      AND document->>'definition_state'='NATIVE_EXECUTABLE';
    IF jsonb_typeof(v_doc->'graph') IS DISTINCT FROM 'object' THEN
        RETURN '{"success":false,"code":"PIPELINE_NOT_READY"}';
    END IF;
    IF NOT ca_studio.c1_pipeline_direct_sources_ready(p_actor,v_doc->'graph') THEN
        RETURN '{"success":false,"code":"PIPELINE_NATIVE_SOURCE_UNAVAILABLE"}';
    END IF;
    IF EXISTS (SELECT 1 FROM jsonb_array_elements(v_doc#>'{graph,outputs}') o WHERE o ? 'destination') THEN
        RETURN '{"success":false,"code":"PIPELINE_NATIVE_DESTINATION_UNAVAILABLE"}';
    END IF;
    PERFORM pg_advisory_xact_lock(hashtext(p_actor::text),hashtext(p_request::text));
    SELECT * INTO v_existing FROM ca_studio.job_run WHERE requested_by=p_actor AND request_id=p_request;
    IF FOUND THEN
        IF v_existing.object_type<>'PIPELINE' OR v_existing.object_id<>p_pipeline
           OR v_existing.pipeline_version IS DISTINCT FROM p_version THEN
            RETURN '{"success":false,"code":"PIPELINE_REQUEST_REUSED"}';
        END IF;
        RETURN jsonb_build_object('success',true,'run_id',v_existing.run_id,'status',v_existing.run_status);
    END IF;
    v_now:=clock_timestamp();
    IF abs(extract(epoch FROM v_now)-p_epoch)>30 THEN RETURN v_denied; END IF;
    INSERT INTO ca_studio.access_request_nonce VALUES(p_nonce,to_timestamp(p_epoch+31)) ON CONFLICT DO NOTHING;
    IF NOT FOUND THEN RETURN v_denied; END IF;
    v_run:=gen_random_uuid();
    INSERT INTO ca_studio.job_run(run_id,object_type,object_id,requested_by,run_status,request_id,pipeline_version)
    VALUES(v_run,'PIPELINE',p_pipeline,p_actor,'QUEUED',p_request,p_version);
    INSERT INTO ca_studio.change_audit(actor_user_id,action,object_type,object_id,result_code)
    VALUES(p_actor,'PIPELINE_SUBMIT','PIPELINE',p_pipeline,'QUEUED');
    RETURN jsonb_build_object('success',true,'run_id',v_run,'status','QUEUED');
END
$oldbody$ THEN RAISE EXCEPTION 'Unexpected baseline: c1_native_pipeline_submit; Stage 2 rolled back'; END IF;
 EXECUTE $definition$CREATE OR REPLACE FUNCTION ca_studio.c1_native_pipeline_submit(
    p_actor uuid,p_pipeline uuid,p_version integer,p_request uuid,
    p_epoch bigint,p_nonce uuid,p_signature text
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER
SET search_path=pg_catalog,pg_temp AS $submit$
DECLARE
    v_key bytea;
    v_context text;
    v_acl jsonb;
    v_doc jsonb;
    v_existing ca_studio.job_run%ROWTYPE;
    v_run uuid;
    v_now timestamptz := clock_timestamp();
    v_denied jsonb := '{"success":false,"code":"PIPELINE_ACCESS_DENIED"}';
BEGIN
    IF current_database()<>'coreanalytics' OR session_user<>'coreanalytics_app'
       OR p_actor IS NULL OR p_pipeline IS NULL OR p_version IS NULL OR p_version<1
       OR p_request IS NULL OR p_epoch IS NULL OR p_nonce IS NULL
       OR abs(extract(epoch FROM v_now)-p_epoch)>30
       OR p_signature IS NULL OR p_signature !~ '^[a-f0-9]{64}$' THEN RETURN v_denied; END IF;
    SELECT secret INTO v_key FROM ca_studio_preview.signing_secret WHERE singleton=1;
    v_context:=p_actor||'|PIPELINE|'||p_pipeline||'|'||p_epoch||'|'||p_nonce;
    IF v_key IS NULL OR encode(public.hmac(convert_to('studio-pipeline-submit-v1|'||v_context||'|'||
       p_version||'|'||p_request,'UTF8'),v_key,'sha256'),'hex')<>p_signature THEN RETURN v_denied; END IF;
    PERFORM 1 FROM ca_studio.object_owner WHERE object_type='PIPELINE' AND object_id=p_pipeline FOR SHARE;
    v_acl:=ca_studio.c1_native_preview_read(p_actor,'PIPELINE',p_pipeline,p_epoch,p_nonce,
        encode(public.hmac(convert_to(v_context,'UTF8'),v_key,'sha256'),'hex'));
    IF coalesce(v_acl#>>'{data,0,effective_role}','') NOT IN ('OWNER','ADMIN','EDITOR') THEN RETURN v_denied; END IF;

    SELECT document->'definition' INTO v_doc FROM ca_studio.object_document
    WHERE object_type='PIPELINE' AND object_id=p_pipeline AND version=p_version
      AND document->>'source'='POSTGRES_NATIVE'
      AND document->>'definition_state'='NATIVE_EXECUTABLE';
    IF jsonb_typeof(v_doc->'graph') IS DISTINCT FROM 'object' THEN
        RETURN '{"success":false,"code":"PIPELINE_NOT_READY"}';
    END IF;
    IF NOT ca_studio.c1_pipeline_direct_sources_ready(p_actor,v_doc->'graph') OR NOT ca_studio.c1_pipeline_output_dependencies_ready(p_actor,p_pipeline,v_doc->'graph') THEN
        RETURN '{"success":false,"code":"PIPELINE_NATIVE_SOURCE_UNAVAILABLE"}';
    END IF;
    IF EXISTS (SELECT 1 FROM jsonb_array_elements(v_doc#>'{graph,outputs}') o WHERE o ? 'destination') THEN
        RETURN '{"success":false,"code":"PIPELINE_NATIVE_DESTINATION_UNAVAILABLE"}';
    END IF;
    PERFORM pg_advisory_xact_lock(hashtext(p_actor::text),hashtext(p_request::text));
    SELECT * INTO v_existing FROM ca_studio.job_run WHERE requested_by=p_actor AND request_id=p_request;
    IF FOUND THEN
        IF v_existing.object_type<>'PIPELINE' OR v_existing.object_id<>p_pipeline
           OR v_existing.pipeline_version IS DISTINCT FROM p_version THEN
            RETURN '{"success":false,"code":"PIPELINE_REQUEST_REUSED"}';
        END IF;
        RETURN jsonb_build_object('success',true,'run_id',v_existing.run_id,'status',v_existing.run_status);
    END IF;
    v_now:=clock_timestamp();
    IF abs(extract(epoch FROM v_now)-p_epoch)>30 THEN RETURN v_denied; END IF;
    INSERT INTO ca_studio.access_request_nonce VALUES(p_nonce,to_timestamp(p_epoch+31)) ON CONFLICT DO NOTHING;
    IF NOT FOUND THEN RETURN v_denied; END IF;
    v_run:=gen_random_uuid();
    INSERT INTO ca_studio.job_run(run_id,object_type,object_id,requested_by,run_status,request_id,pipeline_version)
    VALUES(v_run,'PIPELINE',p_pipeline,p_actor,'QUEUED',p_request,p_version);
    INSERT INTO ca_studio.change_audit(actor_user_id,action,object_type,object_id,result_code)
    VALUES(p_actor,'PIPELINE_SUBMIT','PIPELINE',p_pipeline,'QUEUED');
    RETURN jsonb_build_object('success',true,'run_id',v_run,'status','QUEUED');
END
$submit$;$definition$;
END $guard$;

DO $guard$
DECLARE actual text;
BEGIN
 SELECT prosrc INTO actual FROM pg_proc WHERE oid='ca_studio.c1_native_schedule_target_authorized(uuid,uuid,integer)'::regprocedure AND prosecdef;
 IF actual = $newbody$
DECLARE v_allowed boolean;
BEGIN
 SELECT EXISTS (
    SELECT 1 FROM ca_identity.user_account actor
    JOIN ca_studio.object_catalog c ON c.object_type='PIPELINE' AND c.object_id=p_pipeline AND c.object_status='NATIVE_DRAFT'
    JOIN ca_studio.object_owner owner ON (owner.object_type,owner.object_id)=(c.object_type,c.object_id)
    JOIN ca_studio.object_document d ON (d.object_type,d.object_id,d.version)=(c.object_type,c.object_id,p_version)
    WHERE actor.user_id=p_actor AND actor.is_active AND NOT actor.is_locked
      AND d.document->>'source'='POSTGRES_NATIVE' AND d.document->>'definition_state'='NATIVE_EXECUTABLE'
      AND ca_studio.c1_pipeline_direct_sources_ready(p_actor,d.document#>'{definition,graph}')
      AND ca_studio.c1_pipeline_output_dependencies_ready(p_actor,p_pipeline,d.document#>'{definition,graph}')
      AND EXISTS (SELECT 1 FROM ca_identity.user_group_member gm JOIN ca_identity.user_group g ON g.group_id=gm.group_id AND g.is_active
          JOIN ca_identity.group_menu_access access ON access.group_id=g.group_id AND access.can_view
          JOIN ca_identity.menu menu ON menu.menu_id=access.menu_id AND menu.is_active
          WHERE gm.user_id=p_actor AND menu.menu_code='DATA_STUDIO')
      AND (owner.owner_user_id=p_actor OR EXISTS (SELECT 1 FROM ca_studio.object_share s WHERE s.object_type='PIPELINE'
           AND s.object_id=p_pipeline AND s.access_role='EDITOR' AND ((s.principal_type='USER' AND s.principal_id=p_actor)
           OR (s.principal_type='GROUP' AND EXISTS (SELECT 1 FROM ca_identity.user_group_member gm
                JOIN ca_identity.user_group g ON g.group_id=gm.group_id AND g.is_active WHERE gm.user_id=p_actor AND gm.group_id=s.principal_id))))
        OR EXISTS (SELECT 1 FROM ca_identity.user_group_member gm JOIN ca_identity.user_group g ON g.group_id=gm.group_id AND g.is_active
                   JOIN ca_studio.object_admin_group a ON a.group_id=g.group_id WHERE gm.user_id=p_actor))
 ) INTO v_allowed;
 RETURN v_allowed;
EXCEPTION WHEN data_exception THEN RETURN false;
END
$newbody$ THEN RETURN; END IF;
 IF actual IS DISTINCT FROM $oldbody$
DECLARE v_allowed boolean;
BEGIN
 SELECT EXISTS (
    SELECT 1 FROM ca_identity.user_account actor
    JOIN ca_studio.object_catalog c ON c.object_type='PIPELINE' AND c.object_id=p_pipeline AND c.object_status='NATIVE_DRAFT'
    JOIN ca_studio.object_owner owner ON (owner.object_type,owner.object_id)=(c.object_type,c.object_id)
    JOIN ca_studio.object_document d ON (d.object_type,d.object_id,d.version)=(c.object_type,c.object_id,p_version)
    WHERE actor.user_id=p_actor AND actor.is_active AND NOT actor.is_locked
      AND d.document->>'source'='POSTGRES_NATIVE' AND d.document->>'definition_state'='NATIVE_EXECUTABLE'
      AND ca_studio.c1_pipeline_direct_sources_ready(p_actor,d.document#>'{definition,graph}')
      AND EXISTS (SELECT 1 FROM ca_identity.user_group_member gm JOIN ca_identity.user_group g ON g.group_id=gm.group_id AND g.is_active
          JOIN ca_identity.group_menu_access access ON access.group_id=g.group_id AND access.can_view
          JOIN ca_identity.menu menu ON menu.menu_id=access.menu_id AND menu.is_active
          WHERE gm.user_id=p_actor AND menu.menu_code='DATA_STUDIO')
      AND (owner.owner_user_id=p_actor OR EXISTS (SELECT 1 FROM ca_studio.object_share s WHERE s.object_type='PIPELINE'
           AND s.object_id=p_pipeline AND s.access_role='EDITOR' AND ((s.principal_type='USER' AND s.principal_id=p_actor)
           OR (s.principal_type='GROUP' AND EXISTS (SELECT 1 FROM ca_identity.user_group_member gm
                JOIN ca_identity.user_group g ON g.group_id=gm.group_id AND g.is_active WHERE gm.user_id=p_actor AND gm.group_id=s.principal_id))))
        OR EXISTS (SELECT 1 FROM ca_identity.user_group_member gm JOIN ca_identity.user_group g ON g.group_id=gm.group_id AND g.is_active
                   JOIN ca_studio.object_admin_group a ON a.group_id=g.group_id WHERE gm.user_id=p_actor))
 ) INTO v_allowed;
 RETURN v_allowed;
EXCEPTION WHEN data_exception THEN RETURN false;
END
$oldbody$ THEN RAISE EXCEPTION 'Unexpected baseline: c1_native_schedule_target_authorized; Stage 2 rolled back'; END IF;
 EXECUTE $definition$CREATE OR REPLACE FUNCTION ca_studio.c1_native_schedule_target_authorized(p_actor uuid,p_pipeline uuid,p_version integer)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $target$
DECLARE v_allowed boolean;
BEGIN
 SELECT EXISTS (
    SELECT 1 FROM ca_identity.user_account actor
    JOIN ca_studio.object_catalog c ON c.object_type='PIPELINE' AND c.object_id=p_pipeline AND c.object_status='NATIVE_DRAFT'
    JOIN ca_studio.object_owner owner ON (owner.object_type,owner.object_id)=(c.object_type,c.object_id)
    JOIN ca_studio.object_document d ON (d.object_type,d.object_id,d.version)=(c.object_type,c.object_id,p_version)
    WHERE actor.user_id=p_actor AND actor.is_active AND NOT actor.is_locked
      AND d.document->>'source'='POSTGRES_NATIVE' AND d.document->>'definition_state'='NATIVE_EXECUTABLE'
      AND ca_studio.c1_pipeline_direct_sources_ready(p_actor,d.document#>'{definition,graph}')
      AND ca_studio.c1_pipeline_output_dependencies_ready(p_actor,p_pipeline,d.document#>'{definition,graph}')
      AND EXISTS (SELECT 1 FROM ca_identity.user_group_member gm JOIN ca_identity.user_group g ON g.group_id=gm.group_id AND g.is_active
          JOIN ca_identity.group_menu_access access ON access.group_id=g.group_id AND access.can_view
          JOIN ca_identity.menu menu ON menu.menu_id=access.menu_id AND menu.is_active
          WHERE gm.user_id=p_actor AND menu.menu_code='DATA_STUDIO')
      AND (owner.owner_user_id=p_actor OR EXISTS (SELECT 1 FROM ca_studio.object_share s WHERE s.object_type='PIPELINE'
           AND s.object_id=p_pipeline AND s.access_role='EDITOR' AND ((s.principal_type='USER' AND s.principal_id=p_actor)
           OR (s.principal_type='GROUP' AND EXISTS (SELECT 1 FROM ca_identity.user_group_member gm
                JOIN ca_identity.user_group g ON g.group_id=gm.group_id AND g.is_active WHERE gm.user_id=p_actor AND gm.group_id=s.principal_id))))
        OR EXISTS (SELECT 1 FROM ca_identity.user_group_member gm JOIN ca_identity.user_group g ON g.group_id=gm.group_id AND g.is_active
                   JOIN ca_studio.object_admin_group a ON a.group_id=g.group_id WHERE gm.user_id=p_actor))
 ) INTO v_allowed;
 RETURN v_allowed;
EXCEPTION WHEN data_exception THEN RETURN false;
END
$target$;$definition$;
END $guard$;

DO $guard$
DECLARE actual text;
BEGIN
 SELECT prosrc INTO actual FROM pg_proc WHERE oid='ca_studio.c1_pipeline_execution_authorize(uuid,uuid,bigint)'::regprocedure AND prosecdef;
 IF actual = $newbody$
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
          AND ca_studio.c1_pipeline_output_dependencies_ready(j.requested_by,j.object_id,d.document#>'{definition,graph}')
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
$newbody$ THEN RETURN; END IF;
 IF actual IS DISTINCT FROM $oldbody$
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
$oldbody$ THEN RAISE EXCEPTION 'Unexpected baseline: c1_pipeline_execution_authorize; Stage 2 rolled back'; END IF;
 EXECUTE $definition$CREATE OR REPLACE FUNCTION ca_studio.c1_pipeline_execution_authorize(p_run uuid,p_worker uuid,p_generation bigint)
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
          AND ca_studio.c1_pipeline_output_dependencies_ready(j.requested_by,j.object_id,d.document#>'{definition,graph}')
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
$authorize$;$definition$;
END $guard$;

DO $guard$
DECLARE actual text;
BEGIN
 SELECT prosrc INTO actual FROM pg_proc WHERE oid='ca_studio.c1_native_pipeline_worker_outputs(uuid,uuid,bigint,uuid,text)'::regprocedure AND prosecdef;
 IF actual = $newbody$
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
        'pipeline_name',c.object_name,'version',j.pipeline_version,'private_output',provenance.protected,
        'pipeline_execution_ready',CASE WHEN provenance.protected THEN false ELSE ca_studio.c1_pipeline_output_input_context(p_actor,o.output_version_id,ARRAY[]::uuid[]) IS NOT NULL END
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
        (NOT EXISTS (SELECT 1 FROM jsonb_array_elements(d.document#>'{definition,graph,sources}') src
                     JOIN ca_studio.pipeline_output parent ON src->>'kind'='dataset' AND parent.output_version_id::text=lower(src->>'dataset_id'))
          OR ca_studio.c1_pipeline_output_input_context(p_actor,o.output_version_id,ARRAY[]::uuid[]) IS NOT NULL)
        AND NOT EXISTS (
          SELECT 1 FROM jsonb_array_elements(d.document#>'{definition,graph,sources}') source
          WHERE source->>'kind' IS DISTINCT FROM 'fixed'
            AND (
                source->>'kind' IS DISTINCT FROM 'dataset'
                OR (ca_studio.c1_pipeline_output_input_context(p_actor,(source->>'dataset_id')::uuid,ARRAY[j.object_id]) IS NULL AND NOT EXISTS (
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
                ))
            )
      )
      END;
    IF p_output IS NOT NULL AND jsonb_array_length(v_rows)<>1 THEN RETURN v_denied; END IF;
    RETURN jsonb_build_object('success',true,'data',v_rows);
EXCEPTION WHEN invalid_parameter_value OR data_exception THEN
    RETURN v_denied;
END
$newbody$ THEN RETURN; END IF;
 IF actual IS DISTINCT FROM $oldbody$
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
$oldbody$ THEN RAISE EXCEPTION 'Unexpected baseline: c1_native_pipeline_worker_outputs; Stage 2 rolled back'; END IF;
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
        'pipeline_name',c.object_name,'version',j.pipeline_version,'private_output',provenance.protected,
        'pipeline_execution_ready',CASE WHEN provenance.protected THEN false ELSE ca_studio.c1_pipeline_output_input_context(p_actor,o.output_version_id,ARRAY[]::uuid[]) IS NOT NULL END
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
        (NOT EXISTS (SELECT 1 FROM jsonb_array_elements(d.document#>'{definition,graph,sources}') src
                     JOIN ca_studio.pipeline_output parent ON src->>'kind'='dataset' AND parent.output_version_id::text=lower(src->>'dataset_id'))
          OR ca_studio.c1_pipeline_output_input_context(p_actor,o.output_version_id,ARRAY[]::uuid[]) IS NOT NULL)
        AND NOT EXISTS (
          SELECT 1 FROM jsonb_array_elements(d.document#>'{definition,graph,sources}') source
          WHERE source->>'kind' IS DISTINCT FROM 'fixed'
            AND (
                source->>'kind' IS DISTINCT FROM 'dataset'
                OR (ca_studio.c1_pipeline_output_input_context(p_actor,(source->>'dataset_id')::uuid,ARRAY[j.object_id]) IS NULL AND NOT EXISTS (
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
                ))
            )
      )
      END;
    IF p_output IS NOT NULL AND jsonb_array_length(v_rows)<>1 THEN RETURN v_denied; END IF;
    RETURN jsonb_build_object('success',true,'data',v_rows);
EXCEPTION WHEN invalid_parameter_value OR data_exception THEN
    RETURN v_denied;
END
$outputs$;$definition$;
END $guard$;

COMMIT;
