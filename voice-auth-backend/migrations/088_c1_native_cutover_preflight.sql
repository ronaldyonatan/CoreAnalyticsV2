-- Private projection for cutover preflight. These views cannot move a
-- catalog pointer, take ownership of a BEAM schedule, or publish a job.
CREATE VIEW ca_studio.beam_native_cutover_candidate AS
SELECT candidate.*
FROM ca_studio.beam_native_candidate candidate
JOIN ca_studio.beam_native_candidate_source source
    USING (object_type,object_id,source_version,fingerprint,target_status,access_reverified,revisions)
WHERE candidate.access_reverified
  AND NOT EXISTS (
    SELECT 1
    FROM jsonb_each(candidate.revisions) revision(version,document)
    JOIN ca_studio.object_document existing ON
        (existing.object_type,existing.object_id,existing.version)
        =(candidate.object_type,candidate.object_id,revision.version::integer)
    WHERE existing.document IS DISTINCT FROM revision.document
  );

CREATE VIEW ca_studio.beam_native_schedule_candidate AS
WITH staged AS (
    SELECT catalog.object_id,catalog.current_version,state.target_type,state.target_id,
        state.schedule_definition,
        checkpoint.source_payload->'source_enabled' AS beam_enabled,
        target.source_version,
        target.target_status,
        target.revisions,
        state.schedule_definition->>'pipeline_version' AS beam_pipeline_version
    FROM ca_studio.object_catalog catalog
    JOIN ca_studio.object_owner owner USING (object_type,object_id)
    JOIN ca_studio.beam_verified_object checkpoint USING (object_type,object_id)
    JOIN ca_studio.scheduler_state state ON state.schedule_id=catalog.object_id
    JOIN ca_studio.beam_native_cutover_candidate target
        ON (target.object_type,target.object_id)=(state.target_type,state.target_id)
    WHERE catalog.object_type='SCHEDULE' AND catalog.object_status='SHADOW_CATALOG_ONLY'
      AND catalog.current_version=checkpoint.catalog_version AND catalog.current_version<2147483647
      AND NOT state.enabled AND state.next_fire_at IS NULL AND state.last_fire_at IS NULL
      AND state.schedule_definition=checkpoint.source_payload->'definition'
      AND state.schedule_definition->'enabled'='false'::jsonb
      AND state.schedule_definition->>'schedule_id'=catalog.object_id::text
      AND state.schedule_definition->>'target_id'=state.target_id::text
      AND jsonb_typeof(checkpoint.source_payload->'source_enabled')='boolean'
      AND checkpoint.source_payload->'access'=jsonb_build_object(
          'owner',owner.owner_user_id,'shares',coalesce((
            SELECT jsonb_agg(jsonb_build_array(share.principal_type,share.principal_id,share.access_role)
                ORDER BY share.principal_type,share.principal_id,share.access_role)
            FROM ca_studio.object_share share
            WHERE (share.object_type,share.object_id)=(catalog.object_type,catalog.object_id)
          ),'[]'::jsonb))
      AND NOT EXISTS (
          SELECT 1 FROM ca_studio.object_document existing
          WHERE (existing.object_type,existing.object_id,existing.version)
            =(catalog.object_type,catalog.object_id,catalog.current_version+1)
      )
), resolved AS (
    SELECT staged.*,
        CASE WHEN beam_pipeline_version=source_version::text THEN (source_version+1)::text
             ELSE beam_pipeline_version END AS native_pipeline_version
    FROM staged
)
SELECT object_id,current_version,beam_enabled='true'::jsonb AS beam_checkpoint_enabled,
    schedule_definition || CASE WHEN target_type='PIPELINE'
        THEN jsonb_build_object('pipeline_version',native_pipeline_version::integer)
        ELSE '{}'::jsonb END AS native_definition
FROM resolved
WHERE (target_type='DATASET' AND target_status='NATIVE_STORED_DATASET'
         AND schedule_definition->>'target_type'='STORED' AND beam_pipeline_version IS NULL)
   OR (target_type='PIPELINE' AND schedule_definition->>'target_type'='PIPELINE'
         AND revisions#>>ARRAY[native_pipeline_version,'definition_state']='NATIVE_EXECUTABLE');

REVOKE ALL ON ca_studio.beam_native_cutover_candidate,ca_studio.beam_native_schedule_candidate
    FROM PUBLIC,coreanalytics_app,coreanalytics_pipeline_worker;
