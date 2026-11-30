-- Signed cancellation checks current pipeline execute permission before mutation.
CREATE FUNCTION ca_studio.c1_native_pipeline_cancel(
    p_actor uuid,p_run uuid,p_epoch bigint,p_nonce uuid,p_signature text
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER
SET search_path=pg_catalog,pg_temp AS $cancel$
DECLARE
    v_key bytea;
    v_pipeline uuid;
    v_context text;
    v_acl jsonb;
    v_status text;
    v_denied jsonb := '{"success":false,"code":"PIPELINE_ACCESS_DENIED"}';
BEGIN
    IF current_database()<>'coreanalytics' OR session_user<>'coreanalytics_app'
       OR p_actor IS NULL OR p_run IS NULL OR p_epoch IS NULL OR p_nonce IS NULL
       OR abs(extract(epoch FROM clock_timestamp())-p_epoch)>30
       OR p_signature IS NULL OR p_signature !~ '^[a-f0-9]{64}$' THEN RETURN v_denied; END IF;
    SELECT secret INTO v_key FROM ca_studio_preview.signing_secret WHERE singleton=1;
    IF v_key IS NULL OR encode(public.hmac(convert_to('studio-pipeline-cancel-v1|'||p_actor||'|'||
        p_run||'|'||p_epoch||'|'||p_nonce,'UTF8'),v_key,'sha256'),'hex')<>p_signature THEN
        RETURN v_denied;
    END IF;
    SELECT object_id INTO v_pipeline FROM ca_studio.job_run
    WHERE run_id=p_run AND object_type='PIPELINE' AND pipeline_version IS NOT NULL;
    IF v_pipeline IS NULL THEN RETURN v_denied; END IF;
    PERFORM 1 FROM ca_studio.object_owner WHERE object_type='PIPELINE' AND object_id=v_pipeline FOR SHARE;
    v_context:=p_actor||'|PIPELINE|'||v_pipeline||'|'||p_epoch||'|'||p_nonce;
    v_acl:=ca_studio.c1_native_preview_read(p_actor,'PIPELINE',v_pipeline,p_epoch,p_nonce,
        encode(public.hmac(convert_to(v_context,'UTF8'),v_key,'sha256'),'hex'));
    IF coalesce(v_acl#>>'{data,0,effective_role}','') NOT IN ('OWNER','ADMIN','EDITOR') THEN RETURN v_denied; END IF;
    IF abs(extract(epoch FROM clock_timestamp())-p_epoch)>30 THEN RETURN v_denied; END IF;
    INSERT INTO ca_studio.access_request_nonce VALUES(p_nonce,to_timestamp(p_epoch+31)) ON CONFLICT DO NOTHING;
    IF NOT FOUND THEN RETURN v_denied; END IF;
    UPDATE ca_studio.job_run SET cancel_requested=true,
        run_status=CASE WHEN run_status='QUEUED' THEN 'CANCELLED' ELSE run_status END,
        finished_at=CASE WHEN run_status='QUEUED' THEN clock_timestamp() ELSE finished_at END
    WHERE run_id=p_run AND object_type='PIPELINE' AND pipeline_version IS NOT NULL
      AND run_status IN ('QUEUED','RUNNING')
    RETURNING run_status INTO v_status;
    IF NOT FOUND THEN RETURN '{"success":false,"code":"PIPELINE_CANCEL_UNAVAILABLE"}'; END IF;
    INSERT INTO ca_studio.change_audit(actor_user_id,action,object_type,object_id,result_code)
    VALUES(p_actor,'PIPELINE_CANCEL','PIPELINE',v_pipeline,v_status);
    RETURN jsonb_build_object('success',true,'run_id',p_run,'status',v_status);
END
$cancel$;
REVOKE ALL ON FUNCTION ca_studio.c1_native_pipeline_cancel(uuid,uuid,bigint,uuid,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION ca_studio.c1_native_pipeline_cancel(uuid,uuid,bigint,uuid,text) TO coreanalytics_app;
