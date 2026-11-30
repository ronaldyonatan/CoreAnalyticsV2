-- A verified BEAM artifact can serve as the last-good snapshot during
-- handoff. Imported artifacts stay outside the active job and output queues.
CREATE OR REPLACE VIEW ca_studio.beam_stored_snapshot_source AS
SELECT proof.object_id AS dataset_id,proof.catalog_version,
    jsonb_build_object(
        'output_version_id',ref->'run_id','run_id',ref->'run_id','output_node_id','output',
        'row_count',ref->'row_count','schema_json',(ref->'schema')::text,
        'output_name',dataset.object_name,'finished_at',ref->'finished_at') AS snapshot
FROM ca_studio.beam_verified_object proof
JOIN ca_studio.object_catalog dataset USING (object_type,object_id)
JOIN ca_studio.object_document original ON
    (original.object_type,original.object_id,original.version)=(proof.object_type,proof.object_id,proof.catalog_version)
JOIN ca_studio.dataset_source_binding binding ON binding.dataset_id=proof.object_id
    AND binding.source_document_version=dataset.current_version
JOIN ca_studio.object_catalog connection ON connection.object_type='CONNECTION' AND connection.object_id=binding.connection_id
JOIN ca_studio.connection_metadata metadata ON metadata.connection_id=binding.connection_id
CROSS JOIN LATERAL (SELECT proof.source_payload#>'{stored_snapshot,reference}' AS ref) artifact
WHERE proof.object_type='DATASET' AND binding.access_mode='STORED'
  AND original.document->>'source'='BEAM'
  AND lower(original.document#>>'{definition,connection_id}')=binding.connection_id::text
  AND original.document#>>'{definition,access_mode}'='STORED'
  AND ((binding.source_kind='RELATION'
      AND original.document#>>'{definition,source_schema}'=binding.source_schema
      AND original.document#>>'{definition,source_name}'=binding.source_name
      AND original.document#>>'{definition,source_type}'=binding.source_type)
    OR (binding.source_kind='QUERY'
      AND original.document#>>'{definition,source_schema}'='__coreanalytics_query__'))
  AND proof.source_payload ? 'access'
  AND proof.source_payload#>'{pdp,active}'='false'::jsonb
  AND NOT EXISTS (SELECT 1 FROM ca_studio.row_access_policy policy WHERE policy.dataset_id=binding.dataset_id AND policy.enabled)
  AND proof.source_payload#>>'{stored_snapshot,status}'='PARQUET_MANIFEST_VERIFIED'
  AND ref->>'connection_id'=connection.object_id::text
  AND ref->>'connection_version'=connection.current_version::text
  AND metadata.is_active AND metadata.credential_state='READY'
  AND ref->>'run_id' ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
  AND ref->>'node_id'='output' AND jsonb_typeof(ref->'row_count')='number'
  AND ref->>'row_count' ~ '^[0-9]{1,15}$' AND ref->>'finished_at' IS NOT NULL
  AND ref#>>'{schema,type}'='struct' AND jsonb_typeof(ref#>'{schema,fields}')='array';

REVOKE ALL ON ca_studio.beam_stored_snapshot_source FROM PUBLIC,coreanalytics_app,coreanalytics_pipeline_worker;

CREATE OR REPLACE FUNCTION ca_studio.c1_native_stored_snapshot(p_dataset uuid)
RETURNS jsonb LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $snapshot$
    SELECT coalesce((
        SELECT jsonb_build_object('output_version_id',o.output_version_id,'run_id',j.run_id,
            'output_node_id',o.output_node_id,'row_count',o.row_count,'schema_json',o.schema_json::text,
            'output_name',o.output_name,'finished_at',j.finished_at)
        FROM ca_studio.job_run j JOIN ca_studio.pipeline_output o ON o.run_id=j.run_id
        WHERE j.object_type='DATASET' AND j.object_id=p_dataset AND j.run_status='SUCCEEDED'
          AND o.output_node_id='output' AND ca_studio.c1_pipeline_bound_inputs_current(j.run_id,j.lease_generation)
        ORDER BY j.finished_at DESC,j.run_id DESC LIMIT 1
    ),(
        SELECT verified.snapshot FROM ca_studio.beam_stored_snapshot_source verified
        JOIN ca_studio.object_catalog dataset ON dataset.object_type='DATASET' AND dataset.object_id=verified.dataset_id
        JOIN ca_studio.object_document native ON (native.object_type,native.object_id,native.version)
            =(dataset.object_type,dataset.object_id,dataset.current_version)
        WHERE dataset.object_id=p_dataset AND dataset.object_status='NATIVE_STORED_DATASET'
            AND native.document->>'source'='POSTGRES_NATIVE'
            AND native.document->>'beam_source_version'=verified.catalog_version::text
    ));
$snapshot$;
