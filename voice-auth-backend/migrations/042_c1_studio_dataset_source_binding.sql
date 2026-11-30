-- Stage source references from the verified import. Execution remains disabled.
CREATE TABLE ca_studio.dataset_source_binding (
    dataset_id uuid PRIMARY KEY,
    object_type varchar(16) NOT NULL DEFAULT 'DATASET' CHECK (object_type='DATASET'),
    source_document_version integer NOT NULL,
    connection_id uuid NOT NULL REFERENCES ca_studio.connection_metadata(connection_id),
    access_mode text NOT NULL CHECK (access_mode IN ('DIRECT','STORED')),
    source_kind text NOT NULL CHECK (source_kind IN ('RELATION','COLLECTION','QUERY')),
    source_schema text,
    source_name text,
    source_type text,
    CHECK (
        (source_kind='QUERY' AND source_schema IS NULL AND source_name IS NULL AND source_type IS NULL)
        OR (source_kind<>'QUERY' AND length(btrim(source_schema)) BETWEEN 1 AND 255
            AND length(btrim(source_name)) BETWEEN 1 AND 255
            AND source_schema IS NOT NULL AND source_name IS NOT NULL
            AND source_type IS NOT NULL AND source_type IN ('BASE TABLE','VIEW'))
    ),
    FOREIGN KEY (object_type,dataset_id,source_document_version)
        REFERENCES ca_studio.object_document(object_type,object_id,version)
);
REVOKE ALL ON ca_studio.dataset_source_binding FROM PUBLIC, coreanalytics_app;

INSERT INTO ca_studio.dataset_source_binding (
    dataset_id,source_document_version,connection_id,access_mode,source_kind,source_schema,source_name,source_type
)
SELECT c.object_id,d.version,m.connection_id,src->>'access_mode',
       CASE WHEN binding.is_query THEN 'QUERY'
            WHEN m.connector_type='typesense' THEN 'COLLECTION' ELSE 'RELATION' END,
       CASE WHEN NOT binding.is_query THEN src->>'source_schema' END,
       CASE WHEN NOT binding.is_query THEN src->>'source_name' END,
       CASE WHEN NOT binding.is_query THEN src->>'source_type' END
FROM ca_studio.object_catalog c
JOIN ca_studio.object_document d ON (d.object_type,d.object_id,d.version)
    = (c.object_type,c.object_id,c.current_version)
CROSS JOIN LATERAL (SELECT d.document->'definition' AS src) snapshot
CROSS JOIN LATERAL (
    SELECT lower(src->>'source_schema')='__coreanalytics_query__' AS is_query
) binding
JOIN ca_studio.connection_metadata m ON m.connection_id::text=lower(src->>'connection_id')
WHERE c.object_type='DATASET'
  AND c.object_status='SHADOW_CATALOG_ONLY'
  AND d.document->>'source'='BEAM'
  AND d.document->>'definition_state'='CATALOG_SNAPSHOT_NOT_FULL_DEFINITION'
  AND lower(src->>'dataset_id')=c.object_id::text
  AND binding.is_query IS NOT NULL;

INSERT INTO ca_studio.change_audit(action,object_type,object_id,result_code)
SELECT 'STAGE_DATASET_SOURCE','DATASET',dataset_id,
       CASE WHEN source_kind='QUERY' THEN 'QUERY_TEXT_NOT_IMPORTED' ELSE 'SOURCE_REFERENCE_STAGED' END
FROM ca_studio.dataset_source_binding;
