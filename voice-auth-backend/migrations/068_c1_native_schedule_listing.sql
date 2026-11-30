-- Native schedule drafts. No timer is enabled by this gateway.
CREATE OR REPLACE FUNCTION ca_studio.c1_native_schedule_draft(
    p_actor uuid,p_id uuid,p_epoch bigint,p_nonce uuid,p_payload text,p_signature text
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $schedule$
DECLARE
    v_key bytea; v_context text; v_payload jsonb; v_action text; v_acl jsonb; v_role text;
    v_target uuid; v_version integer; v_doc jsonb; v_name text; v_now timestamptz:=clock_timestamp();
    v_denied jsonb := '{"success":false,"code":"SCHEDULER_ACCESS_DENIED"}'; v_rows jsonb;
BEGIN
    IF current_database()<>'coreanalytics' OR session_user<>'coreanalytics_app' OR p_actor IS NULL
       OR p_epoch IS NULL OR p_nonce IS NULL OR abs(extract(epoch FROM v_now)-p_epoch)>30
       OR p_payload IS NULL OR octet_length(p_payload)>16000 OR p_signature IS NULL
       OR p_signature !~ '^[a-f0-9]{64}$' THEN RETURN v_denied; END IF;
    SELECT secret INTO v_key FROM ca_studio_preview.signing_secret WHERE singleton=1;
    v_context:=p_actor||'|SCHEDULE|'||coalesce(p_id::text,'*')||'|'||p_epoch||'|'||p_nonce;
    IF v_key IS NULL OR encode(public.hmac(convert_to('studio-schedule-draft-v1|'||v_context||'|'||p_payload,'UTF8'),v_key,'sha256'),'hex')<>p_signature THEN RETURN v_denied; END IF;
    v_payload:=p_payload::jsonb;v_action:=v_payload->>'action';
    IF v_action='LIST' AND p_id IS NULL THEN
        v_acl:=ca_studio.c1_native_preview_read(p_actor,'SCHEDULE',NULL,p_epoch,p_nonce,
            encode(public.hmac(convert_to(v_context,'UTF8'),v_key,'sha256'),'hex'));
        IF (v_acl->>'success') IS DISTINCT FROM 'true' THEN RETURN v_denied; END IF;
        SELECT coalesce(jsonb_agg(s.schedule_definition || jsonb_build_object(
            'schedule_id',c.object_id,'schedule_name',c.object_name,'enabled',s.enabled,
            'target_name',target.object_name,'next_run_at',s.next_fire_at,'last_run_at',s.last_fire_at,
            'created_at',c.created_at,'updated_at',c.updated_at) ORDER BY c.updated_at DESC),'[]') INTO v_rows
        FROM jsonb_array_elements(v_acl->'data') visible JOIN ca_studio.object_catalog c
            ON c.object_type='SCHEDULE' AND c.object_id=(visible->>'object_id')::uuid
        JOIN ca_studio.scheduler_state s ON s.schedule_id=c.object_id
        JOIN ca_studio.object_catalog target ON target.object_type=s.target_type AND target.object_id=s.target_id
        WHERE c.object_status='NATIVE_SCHEDULE';
        RETURN jsonb_build_object('success',true,'data',v_rows);
    ELSIF v_action='CREATE' AND p_id IS NOT NULL THEN
        v_acl:=ca_studio.c1_native_preview_read(p_actor,'SCHEDULE',NULL,p_epoch,p_nonce,
            encode(public.hmac(convert_to(p_actor||'|SCHEDULE|*|'||p_epoch||'|'||p_nonce,'UTF8'),v_key,'sha256'),'hex'));
        IF (v_acl->>'success') IS DISTINCT FROM 'true' THEN RETURN v_denied; END IF;
    ELSIF v_action='UPDATE' AND p_id IS NOT NULL THEN
        PERFORM 1 FROM ca_studio.object_owner WHERE object_type='SCHEDULE' AND object_id=p_id FOR UPDATE;
        v_acl:=ca_studio.c1_native_preview_read(p_actor,'SCHEDULE',p_id,p_epoch,p_nonce,
            encode(public.hmac(convert_to(v_context,'UTF8'),v_key,'sha256'),'hex'));
        v_role:=v_acl#>>'{data,0,effective_role}';
        IF coalesce(v_role,'') NOT IN ('OWNER','ADMIN','EDITOR') OR NOT EXISTS
            (SELECT 1 FROM ca_studio.object_catalog WHERE object_type='SCHEDULE' AND object_id=p_id AND object_status='NATIVE_SCHEDULE') THEN RETURN v_denied; END IF;
    ELSE RETURN v_denied;
    END IF;
    v_doc:=v_payload->'definition';v_name:=btrim(v_doc->>'schedule_name');
    IF jsonb_typeof(v_doc) IS DISTINCT FROM 'object' OR coalesce(length(v_name),0) NOT BETWEEN 1 AND 150
       OR v_doc->>'target_type' IS DISTINCT FROM 'PIPELINE' OR v_doc->>'enabled' IS DISTINCT FROM 'false'
       OR coalesce(v_doc->>'target_id','') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
       OR coalesce(v_doc->>'pipeline_version','') !~ '^[1-9][0-9]{0,9}$' THEN
       RETURN '{"success":false,"code":"SCHEDULER_NATIVE_DRAFT_ONLY"}'; END IF;
    v_target:=(v_doc->>'target_id')::uuid;v_version:=(v_doc->>'pipeline_version')::integer;
    PERFORM 1 FROM ca_studio.object_owner WHERE object_type='PIPELINE' AND object_id=v_target FOR SHARE;
    v_acl:=ca_studio.c1_native_preview_read(p_actor,'PIPELINE',v_target,p_epoch,p_nonce,
        encode(public.hmac(convert_to(p_actor||'|PIPELINE|'||v_target||'|'||p_epoch||'|'||p_nonce,'UTF8'),v_key,'sha256'),'hex'));
    IF coalesce(v_acl#>>'{data,0,effective_role}','') NOT IN ('OWNER','ADMIN','EDITOR') THEN RETURN v_denied; END IF;
    IF NOT EXISTS (SELECT 1 FROM ca_studio.object_document d JOIN ca_studio.object_catalog c USING(object_type,object_id)
        WHERE d.object_type='PIPELINE' AND d.object_id=v_target AND d.version=v_version AND c.object_status='NATIVE_DRAFT'
          AND d.document->>'source'='POSTGRES_NATIVE' AND d.document->>'definition_state'='NATIVE_EXECUTABLE') THEN
        RETURN '{"success":false,"code":"SCHEDULER_TARGET_NOT_READY"}'; END IF;
    v_now:=clock_timestamp();IF abs(extract(epoch FROM v_now)-p_epoch)>30 THEN RETURN v_denied; END IF;
    INSERT INTO ca_studio.access_request_nonce VALUES(p_nonce,to_timestamp(p_epoch+31)) ON CONFLICT DO NOTHING;
    IF NOT FOUND THEN RETURN v_denied; END IF;
    IF v_action='CREATE' THEN
        INSERT INTO ca_studio.object_catalog(object_type,object_id,object_name,object_status,created_by)
          VALUES('SCHEDULE',p_id,v_name,'NATIVE_SCHEDULE',p_actor);
        INSERT INTO ca_studio.object_owner(object_type,object_id,owner_user_id) VALUES('SCHEDULE',p_id,p_actor);
        v_version:=1;
    ELSE
        UPDATE ca_studio.object_catalog SET object_name=v_name,current_version=current_version+1,updated_at=now()
          WHERE object_type='SCHEDULE' AND object_id=p_id RETURNING current_version INTO v_version;
    END IF;
    INSERT INTO ca_studio.object_document(object_type,object_id,version,document,created_by)
        VALUES('SCHEDULE',p_id,v_version,jsonb_build_object('source','POSTGRES_NATIVE','definition_state','NATIVE_SCHEDULE_DRAFT','definition',v_doc),p_actor);
    INSERT INTO ca_studio.scheduler_state(schedule_id,target_type,target_id,schedule_definition,enabled)
        VALUES(p_id,'PIPELINE',v_target,v_doc,false)
        ON CONFLICT(schedule_id) DO UPDATE SET target_type='PIPELINE',target_id=excluded.target_id,
            schedule_definition=excluded.schedule_definition,enabled=false,next_fire_at=NULL;
    INSERT INTO ca_studio.change_audit(actor_user_id,action,object_type,object_id,result_code)
        VALUES(p_actor,'SCHEDULE_DRAFT_SAVE','SCHEDULE',p_id,'OK');
    RETURN jsonb_build_object('success',true,'schedule_id',p_id,'version',v_version,'enabled',false);
EXCEPTION WHEN data_exception THEN RETURN v_denied;
END
$schedule$;
REVOKE ALL ON FUNCTION ca_studio.c1_native_schedule_draft(uuid,uuid,bigint,uuid,text,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION ca_studio.c1_native_schedule_draft(uuid,uuid,bigint,uuid,text,text) TO coreanalytics_app;
