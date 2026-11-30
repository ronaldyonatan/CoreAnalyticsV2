-- Internal predicate. The caller authenticates the actor and pipeline separately.
-- Never exposed directly to application or worker roles.
CREATE FUNCTION ca_studio.c1_pipeline_direct_sources_ready(p_actor uuid,p_graph jsonb)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $ready$
DECLARE source jsonb; identifier uuid; allowed boolean; is_admin boolean;
BEGIN
    IF p_actor IS NULL OR jsonb_typeof(p_graph) IS DISTINCT FROM 'object'
       OR jsonb_typeof(p_graph->'sources') IS DISTINCT FROM 'array'
       OR jsonb_array_length(p_graph->'sources')=0
       OR jsonb_typeof(p_graph->'outputs') IS DISTINCT FROM 'array'
       OR EXISTS (SELECT 1 FROM jsonb_array_elements(p_graph->'outputs') output WHERE output ? 'destination') THEN
        RETURN false;
    END IF;
    SELECT EXISTS (SELECT 1 FROM ca_identity.user_group_member gm
        JOIN ca_identity.user_group g ON g.group_id=gm.group_id AND g.is_active
        JOIN ca_studio.object_admin_group a ON a.group_id=g.group_id WHERE gm.user_id=p_actor) INTO is_admin;
    FOR source IN SELECT value FROM jsonb_array_elements(p_graph->'sources') LOOP
        IF source->>'kind'='fixed' THEN CONTINUE; END IF;
        IF source->>'kind' IS DISTINCT FROM 'dataset'
           OR coalesce(source->>'dataset_id','') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN RETURN false; END IF;
        identifier:=(source->>'dataset_id')::uuid;
        SELECT EXISTS (SELECT 1 FROM ca_studio.object_catalog d
            JOIN ca_studio.object_owner own ON (own.object_type,own.object_id)=(d.object_type,d.object_id)
            JOIN ca_studio.dataset_source_binding b ON b.dataset_id=d.object_id AND b.source_document_version=d.current_version
            JOIN ca_studio.connection_metadata c ON c.connection_id=b.connection_id
            JOIN ca_studio.object_owner co ON co.object_type='CONNECTION' AND co.object_id=c.connection_id
            JOIN ca_studio.connection_vault v ON v.connection_id=c.connection_id AND v.key_version=2
            WHERE d.object_type='DATASET' AND d.object_id=identifier AND d.object_status='NATIVE_DIRECT_DATASET'
              AND b.access_mode='DIRECT' AND b.source_kind='RELATION' AND c.connector_type IN ('postgresql','sqlserver')
              AND c.is_active AND c.credential_state='READY' AND (is_admin OR (own.owner_user_id=p_actor AND co.owner_user_id=p_actor))
              AND NOT EXISTS (SELECT 1 FROM ca_studio.row_access_policy policy WHERE policy.dataset_id=d.object_id AND policy.enabled)
        ) INTO allowed;
        IF NOT allowed THEN RETURN false; END IF;
    END LOOP;
    RETURN true;
EXCEPTION WHEN data_exception THEN RETURN false;
END
$ready$;
REVOKE ALL ON FUNCTION ca_studio.c1_pipeline_direct_sources_ready(uuid,jsonb) FROM PUBLIC,coreanalytics_app;
