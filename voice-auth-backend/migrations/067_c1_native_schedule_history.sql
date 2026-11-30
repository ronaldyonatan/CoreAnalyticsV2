-- Bounded history for currently visible native schedules; no table grants.
CREATE FUNCTION ca_studio.c1_native_schedule_history(p_actor uuid,p_epoch bigint,p_nonce uuid,p_signature text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $history$
DECLARE v_key bytea;v_acl jsonb;v_rows jsonb;v_denied jsonb:='{"success":false,"code":"SCHEDULER_ACCESS_DENIED"}';
BEGIN
 IF current_database()<>'coreanalytics' OR session_user<>'coreanalytics_app' OR p_actor IS NULL OR p_epoch IS NULL OR p_nonce IS NULL
    OR abs(extract(epoch FROM clock_timestamp())-p_epoch)>30 OR p_signature IS NULL OR p_signature !~ '^[a-f0-9]{64}$' THEN RETURN v_denied; END IF;
 SELECT secret INTO v_key FROM ca_studio_preview.signing_secret WHERE singleton=1;
 IF v_key IS NULL OR encode(public.hmac(convert_to('studio-schedule-history-v1|'||p_actor||'|'||p_epoch||'|'||p_nonce,'UTF8'),v_key,'sha256'),'hex')<>p_signature THEN RETURN v_denied; END IF;
 v_acl:=ca_studio.c1_native_preview_read(p_actor,'SCHEDULE',NULL,p_epoch,p_nonce,
    encode(public.hmac(convert_to(p_actor||'|SCHEDULE|*|'||p_epoch||'|'||p_nonce,'UTF8'),v_key,'sha256'),'hex'));
 IF (v_acl->>'success') IS DISTINCT FROM 'true' THEN RETURN v_denied; END IF;
 SELECT coalesce(jsonb_agg(row_to_json(events) ORDER BY events.scheduled_at DESC,events.event_id),'[]'::jsonb) INTO v_rows FROM (
    SELECT md5(d.schedule_id::text||'|'||extract(epoch FROM d.scheduled_for)::text) AS event_id,
        d.schedule_id,c.object_name AS schedule_name,target.object_name AS target_name,d.scheduled_for AS scheduled_at,
        coalesce(j.run_status,CASE WHEN d.result_code='ACCESS_REVOKED' THEN 'FAILED' ELSE d.result_code END) AS status,
        d.result_code AS result,1 AS attempt,d.run_id,j.error_code,j.finished_at
    FROM ca_studio.schedule_dispatch d
    JOIN ca_studio.object_catalog c ON c.object_type='SCHEDULE' AND c.object_id=d.schedule_id AND c.object_status='NATIVE_SCHEDULE'
    JOIN ca_studio.scheduler_state s ON s.schedule_id=d.schedule_id
    JOIN ca_studio.object_catalog target ON target.object_type=s.target_type AND target.object_id=s.target_id
    JOIN jsonb_array_elements(v_acl->'data') visible ON visible->>'object_id'=d.schedule_id::text
    LEFT JOIN ca_studio.job_run j ON j.run_id=d.run_id
    ORDER BY d.scheduled_for DESC,d.schedule_id LIMIT 200
 ) events;
 RETURN jsonb_build_object('success',true,'data',v_rows);
EXCEPTION WHEN data_exception THEN RETURN v_denied;
END
$history$;
REVOKE ALL ON FUNCTION ca_studio.c1_native_schedule_history(uuid,bigint,uuid,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION ca_studio.c1_native_schedule_history(uuid,bigint,uuid,text) TO coreanalytics_app;
