-- Lease-bound, credential-free lookup for one Direct relation in a job.
-- No application or worker grant is installed by this migration.
CREATE FUNCTION ca_studio.c1_pipeline_direct_source(
    p_run uuid,p_worker uuid,p_generation bigint,p_dataset uuid
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $source$
DECLARE
    v_result jsonb;
    v_denied jsonb := '{"success":false,"code":"BATCH_SOURCE_NOT_AVAILABLE"}';
BEGIN
    IF p_run IS NULL OR p_worker IS NULL OR p_generation IS NULL OR p_dataset IS NULL THEN RETURN v_denied; END IF;
    SELECT jsonb_build_object('success',true,'data',jsonb_build_object(
        'object_status',dataset.object_status,'access_mode',binding.access_mode,'source_kind',binding.source_kind,
        'connector_type',connection.connector_type,'connection_active',connection.is_active,'row_policy_enabled',false,
        'connection_id',connection.connection_id,'source_schema',binding.source_schema,'source_name',binding.source_name,
        'source_type',binding.source_type,'dataset_version',dataset.current_version,'connection_version',connection_object.current_version
    )) INTO v_result
    FROM ca_studio.job_run job
    JOIN ca_identity.user_account actor ON actor.user_id=job.requested_by AND actor.is_active AND NOT actor.is_locked
    JOIN ca_studio.object_owner pipeline_owner ON pipeline_owner.object_type='PIPELINE' AND pipeline_owner.object_id=job.object_id
    JOIN ca_studio.object_document doc ON (doc.object_type,doc.object_id,doc.version)=(job.object_type,job.object_id,job.pipeline_version)
    JOIN ca_studio.object_catalog dataset ON dataset.object_type='DATASET' AND dataset.object_id=p_dataset
    JOIN ca_studio.object_owner dataset_owner ON (dataset_owner.object_type,dataset_owner.object_id)=(dataset.object_type,dataset.object_id)
    JOIN ca_studio.dataset_source_binding binding ON binding.dataset_id=dataset.object_id AND binding.source_document_version=dataset.current_version
    JOIN ca_studio.connection_metadata connection ON connection.connection_id=binding.connection_id
    JOIN ca_studio.object_catalog connection_object ON connection_object.object_type='CONNECTION' AND connection_object.object_id=connection.connection_id
    JOIN ca_studio.object_owner connection_owner ON (connection_owner.object_type,connection_owner.object_id)=(connection_object.object_type,connection_object.object_id)
    WHERE job.run_id=p_run AND job.object_type='PIPELINE' AND job.run_status='RUNNING'
      AND job.worker_id=p_worker AND job.lease_generation=p_generation AND job.lease_expires_at>clock_timestamp()
      AND NOT job.cancel_requested AND doc.document->>'source'='POSTGRES_NATIVE'
      AND doc.document->>'definition_state'='NATIVE_EXECUTABLE'
      AND jsonb_typeof(doc.document#>'{definition,graph,sources}')='array'
      AND EXISTS (SELECT 1 FROM jsonb_array_elements(doc.document#>'{definition,graph,sources}') s
                  WHERE s->>'kind'='dataset' AND lower(s->>'dataset_id')=p_dataset::text)
      AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(doc.document#>'{definition,graph,sources}') s
                      WHERE s->>'kind' NOT IN ('fixed','dataset') OR s->>'kind' IS NULL)
      AND jsonb_typeof(doc.document#>'{definition,graph,outputs}')='array'
      AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(doc.document#>'{definition,graph,outputs}') o WHERE o ? 'destination')
      AND dataset.object_status='NATIVE_DIRECT_DATASET' AND binding.access_mode='DIRECT' AND binding.source_kind='RELATION'
      AND connection.connector_type IN ('sqlserver','postgresql') AND connection.is_active AND connection.credential_state='READY'
      AND NOT EXISTS (SELECT 1 FROM ca_studio.row_access_policy policy WHERE policy.dataset_id=dataset.object_id AND policy.enabled)
      AND EXISTS (SELECT 1 FROM ca_identity.user_group_member gm JOIN ca_identity.user_group g ON g.group_id=gm.group_id AND g.is_active
                  JOIN ca_identity.group_menu_access ma ON ma.group_id=g.group_id AND ma.can_view
                  JOIN ca_identity.menu mn ON mn.menu_id=ma.menu_id AND mn.is_active
                  WHERE gm.user_id=job.requested_by AND mn.menu_code='DATA_STUDIO')
      AND (pipeline_owner.owner_user_id=job.requested_by OR EXISTS (
            SELECT 1 FROM ca_studio.object_share share WHERE share.object_type='PIPELINE' AND share.object_id=job.object_id
              AND share.access_role='EDITOR' AND ((share.principal_type='USER' AND share.principal_id=job.requested_by)
              OR (share.principal_type='GROUP' AND EXISTS (SELECT 1 FROM ca_identity.user_group_member gm
                  JOIN ca_identity.user_group g ON g.group_id=gm.group_id AND g.is_active
                  WHERE gm.user_id=job.requested_by AND gm.group_id=share.principal_id))))
          OR EXISTS (SELECT 1 FROM ca_identity.user_group_member gm JOIN ca_identity.user_group g ON g.group_id=gm.group_id AND g.is_active
                     JOIN ca_studio.object_admin_group ag ON ag.group_id=g.group_id WHERE gm.user_id=job.requested_by))
      AND ((dataset_owner.owner_user_id=job.requested_by AND connection_owner.owner_user_id=job.requested_by)
           OR EXISTS (SELECT 1 FROM ca_identity.user_group_member gm JOIN ca_identity.user_group g ON g.group_id=gm.group_id AND g.is_active
                      JOIN ca_studio.object_admin_group ag ON ag.group_id=g.group_id WHERE gm.user_id=job.requested_by))
      AND EXISTS (SELECT 1 FROM ca_studio.connection_vault vault WHERE vault.connection_id=connection.connection_id AND vault.key_version=2);
    RETURN coalesce(v_result,v_denied);
EXCEPTION WHEN data_exception THEN RETURN v_denied;
END
$source$;
REVOKE ALL ON FUNCTION ca_studio.c1_pipeline_direct_source(uuid,uuid,bigint,uuid) FROM PUBLIC,coreanalytics_app;
