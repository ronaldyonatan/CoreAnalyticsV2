-- Local Data Forensics: bounded keyset access to existing validation events.
CREATE INDEX historical_validation_event_dataset_event_idx
    ON ca_studio.historical_validation_event(dataset_id, event_id DESC);

CREATE FUNCTION ca_studio.historical_validation_history(
    p_actor uuid, p_dataset uuid, p_epoch bigint, p_nonce uuid,
    p_before bigint, p_signature text
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $history$
DECLARE secret bytea; context text; verdict jsonb; items jsonb; oldest bigint; more boolean;
BEGIN
    IF current_database() <> 'coreanalytics' OR session_user <> 'coreanalytics_app'
       OR p_actor IS NULL OR p_dataset IS NULL OR p_nonce IS NULL OR p_epoch IS NULL
       OR abs(extract(epoch FROM clock_timestamp())-p_epoch)>30
       OR p_before IS NULL OR p_before < 0 OR p_signature IS NULL OR p_signature !~ '^[a-f0-9]{64}$' THEN
        RETURN '{"success":false,"code":"VALIDATION_ACCESS_DENIED"}';
    END IF;
    SELECT s.secret INTO secret FROM ca_studio_preview.signing_secret s WHERE singleton=1;
    context:=p_actor::text||'|DATASET|'||p_dataset::text||'|'||p_epoch::text||'|'||p_nonce::text;
    IF secret IS NULL OR p_signature IS DISTINCT FROM encode(public.hmac(convert_to('historical-history-v1|'||context||'|'||p_before::text,'UTF8'),secret,'sha256'),'hex') THEN
        RETURN '{"success":false,"code":"VALIDATION_ACCESS_DENIED"}';
    END IF;
    -- Reuse the current owner/admin/reviewer checks; no direct table grants.
    verdict:=ca_studio.historical_validation_control(p_actor,p_dataset,p_epoch,p_nonce,'{"action":"VIEW"}',
        encode(public.hmac(convert_to('historical-validation-v1|'||context||'|{"action":"VIEW"}','UTF8'),secret,'sha256'),'hex'));
    IF verdict->>'success' IS DISTINCT FROM 'true' OR verdict->'data' IS NULL OR verdict->'data'='null'::jsonb THEN
        RETURN '{"success":false,"code":"VALIDATION_ACCESS_DENIED"}';
    END IF;
    SELECT coalesce(jsonb_agg(to_jsonb(e) ORDER BY e.event_id DESC),'[]'::jsonb), min(e.event_id)
      INTO items,oldest FROM (
        SELECT ev.event_id,ev.generation,ev.action,ev.actor_user_id,ev.counts,ev.created_at,au.audit_id
        FROM ca_studio.historical_validation_event ev LEFT JOIN ca_studio.historical_validation_audit au
          ON au.dataset_id=ev.dataset_id AND au.comparison_generation=ev.generation-1 AND au.candidate_output_id=ev.candidate_output_id
        WHERE ev.dataset_id=p_dataset AND (p_before=0 OR ev.event_id<p_before)
        ORDER BY ev.event_id DESC LIMIT 50
      ) e;
    SELECT EXISTS(SELECT 1 FROM ca_studio.historical_validation_event
        WHERE dataset_id=p_dataset AND event_id<oldest) INTO more;
    RETURN jsonb_build_object('success',true,'data',jsonb_build_object('items',items,'next_before',CASE WHEN more THEN oldest ELSE NULL END));
END
$history$;
REVOKE ALL ON FUNCTION ca_studio.historical_validation_history(uuid,uuid,bigint,uuid,bigint,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION ca_studio.historical_validation_history(uuid,uuid,bigint,uuid,bigint,text) TO coreanalytics_app;
