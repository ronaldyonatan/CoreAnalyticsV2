-- Read preserved BEAM schedules without registering them with the native worker.
CREATE FUNCTION ca_studio.c1_native_schedule_snapshot_read(p_actor uuid,p_epoch bigint,p_nonce uuid,p_signature text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $snapshot$
DECLARE
    allowed_schedules jsonb;
    allowed_targets jsonb;
    signing_key bytea;
    schedules jsonb;
BEGIN
    allowed_schedules := ca_studio.c1_native_preview_read(p_actor,'SCHEDULE',NULL,p_epoch,p_nonce,p_signature);
    IF allowed_schedules->>'success' IS DISTINCT FROM 'true' THEN
        RETURN '{"success":false,"code":"SCHEDULER_ACCESS_DENIED"}';
    END IF;
    SELECT secret INTO signing_key FROM ca_studio_preview.signing_secret WHERE singleton=1;
    WITH targets AS (
        SELECT kind AS object_type, ca_studio.c1_native_preview_read(p_actor,kind,NULL,p_epoch,p_nonce,
            encode(public.hmac(convert_to(p_actor||'|'||kind||'|*|'||p_epoch||'|'||p_nonce,'UTF8'),
                signing_key,'sha256'),'hex')) AS scope
        FROM (VALUES ('DATASET'),('PIPELINE')) AS types(kind)
    )
    SELECT coalesce(jsonb_agg(jsonb_build_object('object_type',targets.object_type,
        'object_id',target->>'object_id')),'[]'::jsonb)
    INTO allowed_targets FROM targets CROSS JOIN LATERAL jsonb_array_elements(targets.scope->'data') AS target;

    SELECT coalesce(jsonb_agg(jsonb_build_object(
        'schedule_id',catalog.object_id,'schedule_name',catalog.object_name,
        'target_id',target.object_id,'target_name',target.object_name,
        'target_type',source.definition->>'target_type','pipeline_version',source.definition->'pipeline_version',
        'frequency',source.definition->>'frequency','interval_minutes',source.definition->'interval_minutes',
        'time_of_day',source.definition->>'time_of_day','week_day',source.definition->'week_day',
        'month_day',source.definition->'month_day','week_days_mask',source.definition->'week_days_mask',
        'repeat_minutes',source.definition->'repeat_minutes',
        'enabled',false,'next_run_at',NULL,'last_run_at',NULL,'snapshot',true)
        ORDER BY catalog.object_name,catalog.object_id),'[]'::jsonb)
    INTO schedules FROM ca_studio.object_catalog catalog
    JOIN jsonb_array_elements(allowed_schedules->'data') AS allowed ON allowed->>'object_id'=catalog.object_id::text
    JOIN ca_studio.object_document doc ON (doc.object_type,doc.object_id,doc.version)=
        (catalog.object_type,catalog.object_id,catalog.current_version)
    CROSS JOIN LATERAL (SELECT doc.document->'definition' AS definition) source
    JOIN jsonb_array_elements(allowed_targets) AS visible_target
        ON visible_target->>'object_id'=lower(source.definition->>'target_id')
       AND visible_target->>'object_type'=CASE source.definition->>'target_type'
           WHEN 'PIPELINE' THEN 'PIPELINE' WHEN 'STORED' THEN 'DATASET' END
    JOIN ca_studio.object_catalog target ON target.object_type=visible_target->>'object_type'
       AND target.object_id::text=visible_target->>'object_id'
    WHERE catalog.object_type='SCHEDULE' AND catalog.object_status<>'NATIVE_SCHEDULE'
        AND doc.document->>'source'='BEAM' AND doc.document->>'definition_state'='LIST_SNAPSHOT_EXECUTION_DISABLED';
    RETURN jsonb_build_object('success',true,'data',schedules);
END
$snapshot$;
REVOKE ALL ON FUNCTION ca_studio.c1_native_schedule_snapshot_read(uuid,bigint,uuid,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION ca_studio.c1_native_schedule_snapshot_read(uuid,bigint,uuid,text) TO coreanalytics_app;
