-- Reuse immutable run and file identities from verified chart lineage. The
-- imported run remains in terminal history and cannot reach the worker queue.
CREATE VIEW ca_studio.beam_parquet_handoff_source AS
WITH staged AS (
SELECT DISTINCT
    (ref->>'output_version_id')::uuid AS output_id,
    job.run_id,job.pipeline_id,job.version,job.created_at,ref,
    checkpoint.catalog_version AS pipeline_source_version,
    CASE WHEN job.version=checkpoint.catalog_version THEN current_document.document->'definition'
         ELSE checkpoint.source_payload#>ARRAY['pinned_revisions',job.version::text] END AS definition
FROM ca_studio.beam_verified_object chart
JOIN ca_studio.object_document chart_definition ON (chart_definition.object_type,chart_definition.object_id,chart_definition.version)
    =(chart.object_type,chart.object_id,chart.catalog_version)
CROSS JOIN LATERAL (SELECT chart.source_payload#>'{parquet,reference}' AS ref) artifact
JOIN ca_studio.beam_pipeline_job_history job
    ON job.run_id::text=ref->>'run_id' AND job.pipeline_id::text=ref->>'pipeline_id'
    AND job.version::text=ref->>'version' AND job.status='SUCCEEDED'
JOIN ca_studio.beam_verified_object checkpoint ON checkpoint.object_type='PIPELINE' AND checkpoint.object_id=job.pipeline_id
JOIN ca_studio.object_document current_document ON (current_document.object_type,current_document.object_id,current_document.version)
    =(checkpoint.object_type,checkpoint.object_id,checkpoint.catalog_version)
WHERE chart.object_type='CHART' AND chart.source_payload ? 'access' AND checkpoint.source_payload ? 'access'
    AND chart.source_payload#>>'{parquet,status}'='PARQUET_MANIFEST_VERIFIED'
    AND chart_definition.document->>'source'='BEAM'
    AND chart_definition.document#>>'{definition,dataset_kind}'='PARQUET'
    AND lower(chart_definition.document#>>'{definition,dataset_id}')=ref->>'output_version_id'
    AND current_document.document->>'source'='BEAM'
    AND checkpoint.catalog_version<2147483647
    AND ref->>'output_version_id' ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
    AND ref->>'schema_digest' ~ '^[0-9a-f]{64}$' AND ref->>'pipeline_document_digest' ~ '^[0-9a-f]{64}$'
    AND length(ref->>'node_id') BETWEEN 1 AND 80
    AND jsonb_typeof(ref->'row_count')='number' AND ref->>'row_count' ~ '^[0-9]{1,15}$'
    AND ref#>>'{schema,type}'='struct' AND jsonb_typeof(ref#>'{schema,fields}')='array'
    AND jsonb_typeof(ref->'source_datasets')='array'
)
SELECT * FROM staged WHERE output_id IN (SELECT output_id FROM staged GROUP BY output_id HAVING count(*)=1);
REVOKE ALL ON ca_studio.beam_parquet_handoff_source FROM PUBLIC,coreanalytics_app,coreanalytics_pipeline_worker;

CREATE VIEW ca_studio.beam_chart_native_candidate AS
SELECT chart.object_id,chart.current_version AS source_version,
    jsonb_build_object('source','POSTGRES_NATIVE','beam_source_version',chart.current_version,
        'config',document.document->'definition') AS native_document
FROM ca_studio.object_catalog chart
JOIN ca_studio.object_owner owner USING (object_type,object_id)
JOIN ca_studio.object_document document ON (document.object_type,document.object_id,document.version)
    =(chart.object_type,chart.object_id,chart.current_version)
JOIN ca_studio.beam_verified_object proof ON (proof.object_type,proof.object_id,proof.catalog_version)
    =(chart.object_type,chart.object_id,chart.current_version)
WHERE chart.object_type='CHART' AND chart.object_status='SHADOW_CATALOG_ONLY' AND chart.current_version<2147483647
    AND document.document->>'source'='BEAM'
    AND document.document#>>'{definition,dataset_kind}'=proof.source_payload->>'dataset_kind'
    AND proof.source_payload->>'document_digest' ~ '^[0-9a-f]{64}$'
    AND proof.source_payload->'access'=jsonb_build_object('owner',owner.owner_user_id,'shares',coalesce((
        SELECT jsonb_agg(jsonb_build_array(sh.principal_type,sh.principal_id,sh.access_role)
            ORDER BY sh.principal_type,sh.principal_id,sh.access_role)
        FROM ca_studio.object_share sh
        WHERE (sh.object_type,sh.object_id)=(chart.object_type,chart.object_id)
    ),'[]'::jsonb))
    AND NOT EXISTS (SELECT 1 FROM ca_studio.object_document collision
        WHERE (collision.object_type,collision.object_id,collision.version)=(chart.object_type,chart.object_id,chart.current_version+1))
    AND CASE proof.source_payload->>'dataset_kind'
        WHEN 'PARQUET' THEN EXISTS (
            SELECT 1 FROM ca_studio.beam_parquet_handoff_source artifact
            JOIN ca_studio.beam_native_cutover_candidate pipeline ON pipeline.object_type='PIPELINE'
                AND pipeline.object_id=artifact.pipeline_id
            WHERE artifact.output_id::text=lower(document.document#>>'{definition,dataset_id}')
              AND pipeline.revisions#>ARRAY[(
                  CASE WHEN artifact.version=artifact.pipeline_source_version THEN artifact.version+1 ELSE artifact.version END
              )::text,'definition']=artifact.definition)
        WHEN 'DIRECT' THEN EXISTS (
            SELECT 1 FROM ca_studio.beam_native_cutover_candidate dataset
            WHERE dataset.object_type='DATASET' AND dataset.target_status='NATIVE_DIRECT_DATASET'
                AND dataset.object_id::text=lower(document.document#>>'{definition,dataset_id}'))
        WHEN 'STORED' THEN EXISTS (
            SELECT 1 FROM ca_studio.beam_native_cutover_candidate dataset
            WHERE dataset.object_type='DATASET' AND dataset.target_status='NATIVE_STORED_DATASET'
                AND dataset.object_id::text=lower(document.document#>>'{definition,dataset_id}'))
        ELSE false
    END;
REVOKE ALL ON ca_studio.beam_chart_native_candidate FROM PUBLIC,coreanalytics_app,coreanalytics_pipeline_worker;

ALTER FUNCTION ca_studio.c1_native_pipeline_outputs(uuid,uuid,bigint,uuid,text)
    RENAME TO c1_native_pipeline_worker_outputs;
REVOKE ALL ON FUNCTION ca_studio.c1_native_pipeline_worker_outputs(uuid,uuid,bigint,uuid,text)
    FROM PUBLIC,coreanalytics_app,coreanalytics_pipeline_worker;

CREATE FUNCTION ca_studio.c1_native_pipeline_outputs(
    p_actor uuid,p_output uuid,p_epoch bigint,p_nonce uuid,p_signature text
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $outputs$
DECLARE
    signing_key bytea;
    pipeline_scope jsonb;
    dataset_scope jsonb;
    connection_scope jsonb;
    existing jsonb;
    historical jsonb;
    denied CONSTANT jsonb := '{"success":false,"code":"PIPELINE_OUTPUT_ACCESS_DENIED"}';
BEGIN
    existing := ca_studio.c1_native_pipeline_worker_outputs(p_actor,p_output,p_epoch,p_nonce,p_signature);
    IF p_output IS NOT NULL AND existing->>'success'='true' THEN RETURN existing; END IF;
    IF p_output IS NULL AND existing->>'success' IS DISTINCT FROM 'true' THEN RETURN denied; END IF;
    IF current_database()<>'coreanalytics' OR session_user<>'coreanalytics_app'
        OR p_actor IS NULL OR p_epoch IS NULL OR p_nonce IS NULL
        OR abs(extract(epoch FROM clock_timestamp())-p_epoch)>30
        OR p_signature IS NULL OR p_signature !~ '^[a-f0-9]{64}$' THEN RETURN denied; END IF;
    SELECT secret INTO signing_key FROM ca_studio_preview.signing_secret WHERE singleton=1;
    IF signing_key IS NULL OR encode(public.hmac(convert_to('studio-pipeline-output-v1|'||p_actor||'|'||
        coalesce(p_output::text,'*')||'|'||p_epoch||'|'||p_nonce,'UTF8'),signing_key,'sha256'),'hex')<>p_signature THEN
        RETURN denied;
    END IF;
    pipeline_scope := ca_studio.c1_native_preview_read(p_actor,'PIPELINE',NULL,p_epoch,p_nonce,
        encode(public.hmac(convert_to(p_actor||'|PIPELINE|*|'||p_epoch||'|'||p_nonce,'UTF8'),signing_key,'sha256'),'hex'));
    dataset_scope := ca_studio.c1_native_preview_read(p_actor,'DATASET',NULL,p_epoch,p_nonce,
        encode(public.hmac(convert_to(p_actor||'|DATASET|*|'||p_epoch||'|'||p_nonce,'UTF8'),signing_key,'sha256'),'hex'));
    connection_scope := ca_studio.c1_native_preview_read(p_actor,'CONNECTION',NULL,p_epoch,p_nonce,
        encode(public.hmac(convert_to(p_actor||'|CONNECTION|*|'||p_epoch||'|'||p_nonce,'UTF8'),signing_key,'sha256'),'hex'));
    IF pipeline_scope->>'success' IS DISTINCT FROM 'true' OR dataset_scope->>'success' IS DISTINCT FROM 'true'
        OR connection_scope->>'success' IS DISTINCT FROM 'true' THEN RETURN denied; END IF;

    SELECT coalesce(jsonb_agg(jsonb_build_object(
        'output_version_id',artifact.output_id,'output_name',node->>'name',
        'output_node_id',artifact.ref->>'node_id','row_count',artifact.ref->'row_count',
        'schema_json',(artifact.ref->'schema')::text,'schema_digest',artifact.ref->>'schema_digest',
        'created_at',artifact.created_at,'run_id',artifact.run_id,'pipeline_id',artifact.pipeline_id,
        'pipeline_name',pipeline.object_name,'version',artifact.version,'private_output',false
    ) ORDER BY artifact.created_at DESC,artifact.output_id),'[]') INTO historical
    FROM ca_studio.beam_parquet_handoff_source artifact
    JOIN ca_studio.object_catalog pipeline ON pipeline.object_type='PIPELINE' AND pipeline.object_id=artifact.pipeline_id
    JOIN ca_studio.object_document producing ON producing.object_type='PIPELINE' AND producing.object_id=artifact.pipeline_id
        AND producing.version=CASE WHEN artifact.version=artifact.pipeline_source_version THEN artifact.version+1 ELSE artifact.version END
    CROSS JOIN LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(artifact.definition#>'{graph,outputs}')='array'
        THEN artifact.definition#>'{graph,outputs}' ELSE '[]'::jsonb END) node
    WHERE pipeline.object_status='NATIVE_DRAFT'
        AND (p_output IS NULL OR artifact.output_id=p_output)
        AND NOT EXISTS (SELECT 1 FROM ca_studio.pipeline_output live WHERE live.output_version_id=artifact.output_id)
        AND producing.document->>'source'='POSTGRES_NATIVE'
        AND producing.document->>'beam_source_version'=artifact.version::text
        AND producing.document->'definition'=artifact.definition
        AND node->>'id'=artifact.ref->>'node_id'
        AND length(node->>'name') BETWEEN 1 AND 150
        AND (pipeline_scope->'data') @> jsonb_build_array(jsonb_build_object('object_id',pipeline.object_id))
        AND NOT EXISTS (
            SELECT 1 FROM jsonb_array_elements_text(artifact.ref->'source_datasets') dependency(id)
            WHERE NOT EXISTS (
                SELECT 1 FROM ca_studio.object_catalog dataset
                JOIN ca_studio.dataset_source_binding binding ON binding.dataset_id=dataset.object_id
                    AND binding.source_document_version=dataset.current_version
                JOIN ca_studio.object_document document ON (document.object_type,document.object_id,document.version)
                    =(dataset.object_type,dataset.object_id,dataset.current_version)
                JOIN ca_studio.beam_verified_object proof ON proof.object_type='DATASET' AND proof.object_id=dataset.object_id
                WHERE dataset.object_type='DATASET' AND dataset.object_id::text=dependency.id
                    AND dataset.object_status='NATIVE_DIRECT_DATASET' AND binding.access_mode='DIRECT'
                    AND document.document->>'beam_source_version'=proof.catalog_version::text
                    AND proof.source_payload#>'{pdp,active}'='false'::jsonb
                    AND (dataset_scope->'data') @> jsonb_build_array(jsonb_build_object('object_id',dataset.object_id))
                    AND (connection_scope->'data') @> jsonb_build_array(jsonb_build_object('object_id',binding.connection_id))
                    AND NOT EXISTS (SELECT 1 FROM ca_studio.row_access_policy policy
                        WHERE policy.dataset_id=dataset.object_id AND policy.enabled)
            )
        );
    IF p_output IS NOT NULL AND jsonb_array_length(historical)<>1 THEN RETURN denied; END IF;
    RETURN jsonb_build_object('success',true,'data',coalesce(existing->'data','[]') || historical);
EXCEPTION WHEN data_exception THEN RETURN denied;
END
$outputs$;
REVOKE ALL ON FUNCTION ca_studio.c1_native_pipeline_outputs(uuid,uuid,bigint,uuid,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION ca_studio.c1_native_pipeline_outputs(uuid,uuid,bigint,uuid,text) TO coreanalytics_app;
