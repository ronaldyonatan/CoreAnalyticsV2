-- Reconcile catalog pointers with the single current BEAM definition saved by
-- the shadow import. A snapshot or a document with ambiguous provenance is ineligible.
WITH reconciled AS (
    UPDATE ca_studio.object_catalog c
    SET current_version=d.version
    FROM ca_studio.object_document d
    WHERE (d.object_type,d.object_id)=(c.object_type,c.object_id)
      AND c.object_type IN ('PIPELINE','DASHBOARD')
      AND c.object_status='SHADOW_CATALOG_ONLY'
      AND c.current_version=1 AND d.version>1
      AND d.document->>'source'='BEAM'
      AND d.document->>'scope'='ACTOR_VISIBLE_ONLY'
      AND d.document->>'definition_state'='CURRENT_DEFINITION_NOT_HISTORY'
      AND d.document->>'source_version'=d.version::text
      AND jsonb_typeof(d.document->'definition')='object'
      AND NOT EXISTS (
          SELECT 1 FROM ca_studio.object_document other
          WHERE (other.object_type,other.object_id)=(c.object_type,c.object_id)
            AND other.version<>d.version
      )
    RETURNING c.object_type,c.object_id,c.current_version
)
INSERT INTO ca_studio.change_audit(action,object_type,object_id,result_code)
SELECT 'RECONCILE_IMPORT_VERSION',object_type,object_id,'VERSION_1_TO_' || current_version
FROM reconciled;
