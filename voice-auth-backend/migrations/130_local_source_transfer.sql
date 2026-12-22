-- Local native catalog. Preserve the admin-only TRANSFER action and audit trail.
BEGIN;
SET LOCAL search_path = pg_catalog, pg_temp;

CREATE OR REPLACE FUNCTION ca_studio.source_transfer_allowed(actor uuid, kind text, id uuid)
RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT EXISTS (
    SELECT FROM ca_identity.user_group_member m
    JOIN ca_identity.user_group g ON g.group_id=m.group_id AND g.is_active
    JOIN ca_studio.object_admin_group ag ON ag.group_id=g.group_id
    WHERE m.user_id=actor
  ) AND EXISTS (
    SELECT FROM ca_studio.object_catalog c WHERE c.object_type=kind AND c.object_id=id
    AND ((kind='CONNECTION' AND c.object_status='NATIVE_CONNECTION'
          AND NOT EXISTS (SELECT FROM ca_studio.native_connection_archive WHERE connection_id=id))
      OR (kind='DATASET' AND c.object_status IN ('NATIVE_DIRECT_DATASET','NATIVE_STORED_DATASET')
          AND NOT EXISTS (SELECT FROM ca_studio.native_dataset_archive WHERE dataset_id=id)))
  )
$$;

-- Use the same eligibility test for name search and for the locked mutation.
-- A direct dataset can only appear in the recipient's catalog with source access.
CREATE OR REPLACE FUNCTION ca_studio.source_owner_eligible(target uuid, kind text, id uuid)
RETURNS boolean LANGUAGE sql STABLE AS $$
  WITH groups AS (
    SELECT g.group_id FROM ca_identity.user_account u
    JOIN ca_identity.user_group_member m ON m.user_id=u.user_id
    JOIN ca_identity.user_group g ON g.group_id=m.group_id AND g.is_active
    WHERE u.user_id=target AND u.is_active AND NOT u.is_locked
  ), menus AS (
    SELECT mn.route_key FROM groups g
    JOIN ca_identity.group_menu_access ma ON ma.group_id=g.group_id AND ma.can_view
    JOIN ca_identity.menu mn ON mn.menu_id=ma.menu_id AND mn.is_active
    WHERE (mn.menu_code='DATA_STUDIO_DATASETS' AND mn.route_key='studio_datasets')
       OR (mn.menu_code='DATA_STUDIO_CONNECTIONS' AND mn.route_key='data_studio')
  )
  SELECT EXISTS (SELECT FROM menus WHERE route_key=CASE kind WHEN 'CONNECTION' THEN 'data_studio' WHEN 'DATASET' THEN 'studio_datasets' END)
    AND (kind='CONNECTION' OR EXISTS (
      SELECT FROM ca_studio.object_catalog c
      JOIN ca_studio.dataset_source_binding b ON b.dataset_id=c.object_id AND b.source_document_version=c.current_version
      JOIN ca_studio.connection_metadata cm ON cm.connection_id=b.connection_id
      JOIN ca_studio.object_owner o ON o.object_type='CONNECTION' AND o.object_id=cm.connection_id
      WHERE c.object_type='DATASET' AND c.object_id=id AND (
        c.object_status='NATIVE_STORED_DATASET' OR (
          c.object_status='NATIVE_DIRECT_DATASET' AND EXISTS (SELECT FROM menus WHERE route_key='data_studio')
          AND (o.owner_user_id=target
            OR EXISTS (SELECT FROM groups JOIN ca_studio.object_admin_group USING(group_id))
            OR (b.source_kind='RELATION' AND cm.connector_type IN ('sqlserver','postgresql') AND EXISTS (
              SELECT FROM ca_studio.object_share s WHERE s.object_type='CONNECTION' AND s.object_id=cm.connection_id
                AND ((s.principal_type='USER' AND s.principal_id=target)
                  OR (s.principal_type='GROUP' AND s.principal_id IN (SELECT group_id FROM groups)))
            ))
          )
        )
      )
    ))
$$;
REVOKE ALL ON FUNCTION ca_studio.source_transfer_allowed(uuid,text,uuid),
    ca_studio.source_owner_eligible(uuid,text,uuid) FROM PUBLIC,coreanalytics_app;

DO $migration$
DECLARE
    preview text := pg_get_functiondef('ca_studio.c1_native_preview_read(uuid,text,uuid,bigint,uuid,text)'::regprocedure);
    sharing text := pg_get_functiondef('ca_studio.c1_native_source_sharing(uuid,text,uuid,bigint,uuid,text,text)'::regprocedure);
    access_fn text := pg_get_functiondef('ca_studio.c1_native_change_access(uuid,text,uuid,bigint,uuid,text,text)'::regprocedure);
    context_fn text := pg_get_functiondef('ca_studio.c1_pipeline_input_context(uuid,uuid,boolean)'::regprocedure);
    catalog text := pg_get_functiondef('ca_studio.c1_native_direct_catalog(uuid,bigint,uuid,text)'::regprocedure);
    role_field constant text := $q$'effective_role',visible->>'effective_role'$q$;
    old_gate constant text := $q$m.user_id=p_actor AND (mn.menu_code='DATA_STUDIO'
        OR (p_kind='CONNECTION' AND mn.menu_code='DATA_STUDIO_CONNECTIONS' AND mn.route_key='data_studio'))$q$;
    old_context constant text := $q$WHERE gm.user_id=p_actor AND mn.menu_code='DATA_STUDIO')$q$;
    old_directory constant text := $q$WHERE principal_kind='USER' AND user_id<>owner_id AND is_active AND NOT is_locked$q$;
    old_case constant text := $q$WHEN 'TRANSFER' THEN$q$;
BEGIN
    IF current_database()<>'coreanalytics' THEN RAISE EXCEPTION 'Expected local CoreAnalytics database'; END IF;
    IF strpos(catalog,'''owner_name''')=0 THEN
        IF strpos(catalog,role_field)=0 THEN RAISE EXCEPTION 'Unexpected direct catalog'; END IF;
        EXECUTE replace(catalog,role_field,role_field||$q$,
            'owner_name',(SELECT coalesce(nullif(u.display_name,''),u.username)
              FROM ca_identity.user_account u WHERE u.user_id=(visible->>'owner_user_id')::uuid)$q$);
    END IF;
    IF strpos(preview,'DATA_STUDIO_DATASETS')=0 THEN
        IF strpos(preview,old_gate)=0 THEN RAISE EXCEPTION 'Expected migration 129'; END IF;
        EXECUTE replace(preview,old_gate,'('||old_gate||$q$
        OR (m.user_id=p_actor AND p_kind='DATASET' AND mn.menu_code='DATA_STUDIO_DATASETS' AND mn.route_key='studio_datasets'))$q$);
    END IF;
    -- Both ownership checks and all existing source/row policies still apply.
    IF strpos(context_fn,'DATA_STUDIO_DATASETS')=0 THEN
        IF strpos(context_fn,old_context)=0 THEN RAISE EXCEPTION 'Unexpected source context'; END IF;
        EXECUTE replace(context_fn,old_context,$q$WHERE gm.user_id=p_actor
            AND mn.menu_code IN ('DATA_STUDIO','DATA_STUDIO_DATASETS','DATA_STUDIO_CONNECTIONS')
            HAVING bool_or(mn.menu_code='DATA_STUDIO') OR (
                bool_or(mn.menu_code='DATA_STUDIO_DATASETS' AND mn.route_key='studio_datasets')
                AND bool_or(mn.menu_code='DATA_STUDIO_CONNECTIONS' AND mn.route_key='data_studio')))$q$);
    END IF;
    IF strpos(sharing,'''can_transfer''')=0 THEN
        IF strpos(sharing,'''can_manage'',manages,')=0 OR strpos(sharing,old_directory)=0 OR
            strpos(sharing,'principal_kind := command')=0 THEN RAISE EXCEPTION 'Unexpected sharing function'; END IF;
        sharing := replace(sharing,'''can_manage'',manages,',$q$'can_manage',manages,
            'can_transfer',manages AND p_kind IN ('CONNECTION','DATASET') AND ca_studio.source_transfer_allowed(p_actor,p_kind,p_id),$q$);
        sharing := replace(sharing,'principal_kind := command',$q$IF command->>'purpose'='transfer' AND
            (command->>'principal_type' IS DISTINCT FROM 'USER' OR NOT ca_studio.source_transfer_allowed(p_actor,p_kind,p_id))
            THEN RETURN denied; END IF;
        principal_kind := command$q$);
        EXECUTE replace(sharing,old_directory,old_directory||$q$
                AND (command->>'purpose' IS DISTINCT FROM 'transfer' OR ca_studio.source_owner_eligible(user_id,p_kind,p_id))$q$);
    END IF;
    IF strpos(access_fn,'expected_owner_id')=0 THEN
        IF strpos(access_fn,'IF v_action <> ''REVOKE'' AND NOT (')=0 OR strpos(access_fn,old_case)=0
          OR strpos(access_fn,'FOR UPDATE')=0 THEN RAISE EXCEPTION 'Unexpected access function'; END IF;
        access_fn := replace(access_fn,'IF v_action <> ''REVOKE'' AND NOT (',$q$
        IF v_action='TRANSFER' AND p_kind IN ('CONNECTION','DATASET') AND (
            v_command->>'expected_owner_id' IS DISTINCT FROM v_owner::text OR v_owner=v_target
            OR NOT ca_studio.source_transfer_allowed(p_actor,p_kind,p_id)
            OR NOT ca_studio.source_owner_eligible(v_target,p_kind,p_id)
        ) THEN RETURN false; END IF;
        IF v_action <> 'REVOKE' AND NOT ($q$);
        EXECUTE replace(access_fn,old_case,old_case||$q$
        IF p_kind IN ('CONNECTION','DATASET') THEN
            DELETE FROM ca_studio.object_share WHERE object_type=p_kind AND object_id=p_id
                AND principal_type='USER' AND principal_id=v_target;
        END IF;$q$);
    END IF;
END
$migration$;
COMMIT;
