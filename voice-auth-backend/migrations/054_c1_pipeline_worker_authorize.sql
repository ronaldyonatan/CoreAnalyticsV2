-- Live authorization for an already leased, immutable Fixed Input job.
-- Execute permission must be granted only to the dedicated worker role.
CREATE FUNCTION ca_studio.c1_pipeline_execution_authorize(p_run uuid,p_worker uuid,p_generation bigint)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $authorize$
DECLARE v_allowed boolean;
BEGIN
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
          AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(d.document#>'{definition,graph,sources}') source
                          WHERE source->>'kind' IS DISTINCT FROM 'fixed')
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
$authorize$;
REVOKE ALL ON FUNCTION ca_studio.c1_pipeline_execution_authorize(uuid,uuid,bigint) FROM PUBLIC,coreanalytics_app;
