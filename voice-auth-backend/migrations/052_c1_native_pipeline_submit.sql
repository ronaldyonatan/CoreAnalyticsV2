-- Signed submission is separate from worker access. Every attempt is pinned
-- to an immutable document and idempotent per actor and request ID.
CREATE FUNCTION ca_studio.c1_native_pipeline_submit(
    p_actor uuid,p_pipeline uuid,p_version integer,p_request uuid,
    p_epoch bigint,p_nonce uuid,p_signature text
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER
SET search_path=pg_catalog,pg_temp AS $submit$
DECLARE
    v_key bytea;
    v_context text;
    v_acl jsonb;
    v_doc jsonb;
    v_existing ca_studio.job_run%ROWTYPE;
    v_run uuid;
    v_now timestamptz := clock_timestamp();
    v_denied jsonb := '{"success":false,"code":"PIPELINE_ACCESS_DENIED"}';
BEGIN
    IF current_database()<>'coreanalytics' OR session_user<>'coreanalytics_app'
       OR p_actor IS NULL OR p_pipeline IS NULL OR p_version IS NULL OR p_version<1
       OR p_request IS NULL OR p_epoch IS NULL OR p_nonce IS NULL
       OR abs(extract(epoch FROM v_now)-p_epoch)>30
       OR p_signature IS NULL OR p_signature !~ '^[a-f0-9]{64}$' THEN RETURN v_denied; END IF;
    SELECT secret INTO v_key FROM ca_studio_preview.signing_secret WHERE singleton=1;
    v_context:=p_actor||'|PIPELINE|'||p_pipeline||'|'||p_epoch||'|'||p_nonce;
    IF v_key IS NULL OR encode(public.hmac(convert_to('studio-pipeline-submit-v1|'||v_context||'|'||
       p_version||'|'||p_request,'UTF8'),v_key,'sha256'),'hex')<>p_signature THEN RETURN v_denied; END IF;
    PERFORM 1 FROM ca_studio.object_owner WHERE object_type='PIPELINE' AND object_id=p_pipeline FOR SHARE;
    v_acl:=ca_studio.c1_native_preview_read(p_actor,'PIPELINE',p_pipeline,p_epoch,p_nonce,
        encode(public.hmac(convert_to(v_context,'UTF8'),v_key,'sha256'),'hex'));
    IF coalesce(v_acl#>>'{data,0,effective_role}','') NOT IN ('OWNER','ADMIN','EDITOR') THEN RETURN v_denied; END IF;

    SELECT document->'definition' INTO v_doc FROM ca_studio.object_document
    WHERE object_type='PIPELINE' AND object_id=p_pipeline AND version=p_version
      AND document->>'source'='POSTGRES_NATIVE'
      AND document->>'definition_state'='NATIVE_EXECUTABLE';
    IF jsonb_typeof(v_doc->'graph') IS DISTINCT FROM 'object' THEN
        RETURN '{"success":false,"code":"PIPELINE_NOT_READY"}';
    END IF;
    IF jsonb_typeof(v_doc#>'{graph,sources}') IS DISTINCT FROM 'array'
       OR jsonb_array_length(v_doc#>'{graph,sources}')=0
       OR EXISTS (SELECT 1 FROM jsonb_array_elements(v_doc#>'{graph,sources}') s
                  WHERE s->>'kind' IS DISTINCT FROM 'fixed') THEN
        RETURN '{"success":false,"code":"PIPELINE_NATIVE_SOURCE_UNAVAILABLE"}';
    END IF;
    IF EXISTS (SELECT 1 FROM jsonb_array_elements(v_doc#>'{graph,outputs}') o WHERE o ? 'destination') THEN
        RETURN '{"success":false,"code":"PIPELINE_NATIVE_DESTINATION_UNAVAILABLE"}';
    END IF;
    PERFORM pg_advisory_xact_lock(hashtext(p_actor::text),hashtext(p_request::text));
    SELECT * INTO v_existing FROM ca_studio.job_run WHERE requested_by=p_actor AND request_id=p_request;
    IF FOUND THEN
        IF v_existing.object_type<>'PIPELINE' OR v_existing.object_id<>p_pipeline
           OR v_existing.pipeline_version IS DISTINCT FROM p_version THEN
            RETURN '{"success":false,"code":"PIPELINE_REQUEST_REUSED"}';
        END IF;
        RETURN jsonb_build_object('success',true,'run_id',v_existing.run_id,'status',v_existing.run_status);
    END IF;
    v_now:=clock_timestamp();
    IF abs(extract(epoch FROM v_now)-p_epoch)>30 THEN RETURN v_denied; END IF;
    INSERT INTO ca_studio.access_request_nonce VALUES(p_nonce,to_timestamp(p_epoch+31)) ON CONFLICT DO NOTHING;
    IF NOT FOUND THEN RETURN v_denied; END IF;
    v_run:=gen_random_uuid();
    INSERT INTO ca_studio.job_run(run_id,object_type,object_id,requested_by,run_status,request_id,pipeline_version)
    VALUES(v_run,'PIPELINE',p_pipeline,p_actor,'QUEUED',p_request,p_version);
    INSERT INTO ca_studio.change_audit(actor_user_id,action,object_type,object_id,result_code)
    VALUES(p_actor,'PIPELINE_SUBMIT','PIPELINE',p_pipeline,'QUEUED');
    RETURN jsonb_build_object('success',true,'run_id',v_run,'status','QUEUED');
END
$submit$;
REVOKE ALL ON FUNCTION ca_studio.c1_native_pipeline_submit(uuid,uuid,integer,uuid,bigint,uuid,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION ca_studio.c1_native_pipeline_submit(uuid,uuid,integer,uuid,bigint,uuid,text) TO coreanalytics_app;
