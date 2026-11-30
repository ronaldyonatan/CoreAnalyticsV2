-- Schedule native STORED datasets using the existing worker and lease queue.
ALTER TABLE ca_studio.schedule_dispatch DROP CONSTRAINT schedule_dispatch_result_code_check;
ALTER TABLE ca_studio.schedule_dispatch ADD CONSTRAINT schedule_dispatch_result_code_check
    CHECK (result_code IN ('QUEUED','ACCESS_REVOKED','INVALID_SCHEDULE','SKIPPED_BUSY'));

CREATE OR REPLACE FUNCTION ca_studio.c1_native_schedule_draft(
    p_actor uuid,p_id uuid,p_epoch bigint,p_nonce uuid,p_payload text,p_signature text
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $schedule$
DECLARE
    v_key bytea; v_context text; v_payload jsonb; v_action text; v_acl jsonb; v_role text;
    v_target uuid; v_kind text; v_version integer; v_doc jsonb; v_name text; v_now timestamptz:=clock_timestamp();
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
    v_kind:=CASE v_doc->>'target_type' WHEN 'STORED' THEN 'DATASET' WHEN 'PIPELINE' THEN 'PIPELINE' END;
    IF jsonb_typeof(v_doc) IS DISTINCT FROM 'object' OR coalesce(length(v_name),0) NOT BETWEEN 1 AND 150
       OR v_kind IS NULL OR v_doc->>'enabled' IS DISTINCT FROM 'false'
       OR coalesce(v_doc->>'target_id','') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
       OR (v_kind='PIPELINE' AND coalesce(v_doc->>'pipeline_version','') !~ '^[1-9][0-9]{0,9}$')
       OR (v_kind='DATASET' AND v_doc->>'pipeline_version' IS NOT NULL) THEN
       RETURN '{"success":false,"code":"SCHEDULER_NATIVE_DRAFT_ONLY"}'; END IF;
    v_target:=(v_doc->>'target_id')::uuid;v_version:=(v_doc->>'pipeline_version')::integer;
    PERFORM 1 FROM ca_studio.object_owner WHERE object_type=v_kind AND object_id=v_target FOR SHARE;
    v_acl:=ca_studio.c1_native_preview_read(p_actor,v_kind,v_target,p_epoch,p_nonce,
        encode(public.hmac(convert_to(p_actor||'|'||v_kind||'|'||v_target||'|'||p_epoch||'|'||p_nonce,'UTF8'),v_key,'sha256'),'hex'));
    IF coalesce(v_acl#>>'{data,0,effective_role}','') NOT IN ('OWNER','ADMIN','EDITOR') THEN RETURN v_denied; END IF;
    IF v_kind='DATASET' THEN
        IF ca_studio.c1_pipeline_input_context(p_actor,v_target,true) IS NULL THEN
            RETURN '{"success":false,"code":"SCHEDULER_TARGET_NOT_READY"}';
        END IF;
    ELSIF NOT EXISTS (SELECT 1 FROM ca_studio.object_document d JOIN ca_studio.object_catalog c USING(object_type,object_id)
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
        VALUES(p_id,v_kind,v_target,v_doc,false)
        ON CONFLICT(schedule_id) DO UPDATE SET target_type=excluded.target_type,target_id=excluded.target_id,
            schedule_definition=excluded.schedule_definition,enabled=false,next_fire_at=NULL;
    INSERT INTO ca_studio.change_audit(actor_user_id,action,object_type,object_id,result_code)
        VALUES(p_actor,'SCHEDULE_DRAFT_SAVE','SCHEDULE',p_id,'OK');
    RETURN jsonb_build_object('success',true,'schedule_id',p_id,'version',v_version,'enabled',false);
EXCEPTION WHEN data_exception THEN RETURN v_denied;
END
$schedule$;
CREATE OR REPLACE FUNCTION ca_studio.c1_native_schedule_toggle(p_actor uuid,p_id uuid,p_enabled boolean,p_epoch bigint,p_nonce uuid,p_signature text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $toggle$
DECLARE v_key bytea;v_context text;v_acl jsonb;v_role text;v_owner uuid;v_state ca_studio.scheduler_state%ROWTYPE;
        v_next timestamptz;v_now timestamptz:=clock_timestamp();v_denied jsonb:='{"success":false,"code":"SCHEDULER_ACCESS_DENIED"}';
BEGIN
 IF current_database()<>'coreanalytics' OR session_user<>'coreanalytics_app' OR p_actor IS NULL OR p_id IS NULL
    OR p_enabled IS NULL OR p_epoch IS NULL OR p_nonce IS NULL OR abs(extract(epoch FROM v_now)-p_epoch)>30
    OR p_signature IS NULL OR p_signature !~ '^[a-f0-9]{64}$' THEN RETURN v_denied; END IF;
 SELECT secret INTO v_key FROM ca_studio_preview.signing_secret WHERE singleton=1;
 v_context:=p_actor||'|SCHEDULE|'||p_id||'|'||p_epoch||'|'||p_nonce;
 IF v_key IS NULL OR encode(public.hmac(convert_to('studio-schedule-toggle-v1|'||v_context||'|'||p_enabled::text,'UTF8'),v_key,'sha256'),'hex')<>p_signature THEN RETURN v_denied; END IF;
 SELECT owner_user_id INTO v_owner FROM ca_studio.object_owner WHERE object_type='SCHEDULE' AND object_id=p_id FOR UPDATE;
 v_acl:=ca_studio.c1_native_preview_read(p_actor,'SCHEDULE',p_id,p_epoch,p_nonce,encode(public.hmac(convert_to(v_context,'UTF8'),v_key,'sha256'),'hex'));
 v_role:=v_acl#>>'{data,0,effective_role}';
 IF coalesce(v_role,'') NOT IN ('OWNER','ADMIN','EDITOR') THEN RETURN v_denied; END IF;
 SELECT s.* INTO v_state FROM ca_studio.scheduler_state s JOIN ca_studio.object_catalog c ON c.object_type='SCHEDULE' AND c.object_id=s.schedule_id
 WHERE s.schedule_id=p_id AND c.object_status='NATIVE_SCHEDULE' FOR UPDATE OF s;
 IF NOT FOUND THEN RETURN v_denied; END IF;
 IF v_state.enabled=p_enabled THEN
    RETURN jsonb_build_object('success',true,'schedule_id',p_id,'enabled',p_enabled,'next_run_at',v_state.next_fire_at);
 END IF;
 IF p_enabled THEN
    IF (CASE v_state.target_type
        WHEN 'DATASET' THEN ca_studio.c1_pipeline_input_context(v_owner,v_state.target_id,true) IS NULL
        ELSE NOT ca_studio.c1_native_schedule_target_authorized(v_owner,v_state.target_id,(v_state.schedule_definition->>'pipeline_version')::integer)
        END) THEN
        RETURN '{"success":false,"code":"SCHEDULER_TARGET_NOT_READY"}'; END IF;
    v_next:=ca_studio.c1_native_schedule_next_fire(v_state.schedule_definition,v_now);
    IF v_next IS NULL OR v_next<=v_now THEN RETURN '{"success":false,"code":"SCHEDULER_INPUT_INVALID"}'; END IF;
 END IF;
 v_now:=clock_timestamp();IF abs(extract(epoch FROM v_now)-p_epoch)>30 THEN RETURN v_denied; END IF;
 INSERT INTO ca_studio.access_request_nonce VALUES(p_nonce,to_timestamp(p_epoch+31)) ON CONFLICT DO NOTHING;
 IF NOT FOUND THEN RETURN v_denied; END IF;
 UPDATE ca_studio.scheduler_state SET enabled=p_enabled,next_fire_at=CASE WHEN p_enabled THEN v_next ELSE NULL END WHERE schedule_id=p_id;
 INSERT INTO ca_studio.change_audit(actor_user_id,action,object_type,object_id,result_code)
 VALUES(p_actor,CASE WHEN p_enabled THEN 'SCHEDULE_ENABLE' ELSE 'SCHEDULE_DISABLE' END,'SCHEDULE',p_id,'OK');
 RETURN jsonb_build_object('success',true,'schedule_id',p_id,'enabled',p_enabled,'next_run_at',v_next);
EXCEPTION WHEN data_exception THEN RETURN v_denied;
END
$toggle$;
CREATE OR REPLACE FUNCTION ca_studio.c1_native_schedule_tick()
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $tick$
DECLARE v_state ca_studio.scheduler_state%ROWTYPE;v_owner uuid;v_now timestamptz:=clock_timestamp();v_next timestamptz;
        v_run uuid;v_result text;v_version integer;v_input jsonb;
BEGIN
 SELECT s.* INTO v_state FROM ca_studio.scheduler_state s JOIN ca_studio.object_catalog c
   ON c.object_type='SCHEDULE' AND c.object_id=s.schedule_id AND c.object_status='NATIVE_SCHEDULE'
 WHERE s.enabled AND s.next_fire_at IS NOT NULL AND s.next_fire_at<=v_now
 ORDER BY s.next_fire_at,s.schedule_id FOR UPDATE OF s SKIP LOCKED LIMIT 1;
 IF NOT FOUND THEN RETURN '{"has_event":false}'; END IF;
 SELECT owner_user_id INTO v_owner FROM ca_studio.object_owner WHERE object_type='SCHEDULE' AND object_id=v_state.schedule_id;
 v_version:=(v_state.schedule_definition->>'pipeline_version')::integer;
 v_next:=ca_studio.c1_native_schedule_next_fire(v_state.schedule_definition,v_now);
 IF v_next IS NULL OR v_next<=v_now THEN
    v_result:='INVALID_SCHEDULE';
 ELSIF v_state.target_type='DATASET' THEN
    v_input:=ca_studio.c1_pipeline_input_context(v_owner,v_state.target_id,true);
    IF v_input IS NULL THEN
        v_result:='ACCESS_REVOKED';
    ELSE
        -- Serialize with manual refresh. Skip this slot if a refresh holds the dataset.
        PERFORM 1 FROM ca_studio.object_owner WHERE object_type='DATASET'
            AND object_id=v_state.target_id FOR UPDATE SKIP LOCKED;
        IF NOT FOUND THEN
            v_result:='SKIPPED_BUSY';
        ELSE
            INSERT INTO ca_studio.job_run(run_id,object_type,object_id,requested_by,run_status,request_id,pipeline_version)
            VALUES(gen_random_uuid(),'DATASET',v_state.target_id,v_owner,'QUEUED',gen_random_uuid(),
                (v_input->>'dataset_version')::integer)
            ON CONFLICT (object_id) WHERE object_type='DATASET' AND pipeline_version IS NOT NULL
                AND run_status IN ('QUEUED','RUNNING') DO NOTHING
            RETURNING run_id INTO v_run;
            v_result:=CASE WHEN v_run IS NULL THEN 'SKIPPED_BUSY' ELSE 'QUEUED' END;
        END IF;
    END IF;
 ELSIF NOT ca_studio.c1_native_schedule_target_authorized(v_owner,v_state.target_id,v_version) THEN
    v_result:='ACCESS_REVOKED';
 ELSE
    v_run:=gen_random_uuid();v_result:='QUEUED';
    INSERT INTO ca_studio.job_run(run_id,object_type,object_id,requested_by,run_status,request_id,pipeline_version)
    VALUES(v_run,'PIPELINE',v_state.target_id,v_owner,'QUEUED',gen_random_uuid(),v_version);
 END IF;
 INSERT INTO ca_studio.schedule_dispatch(schedule_id,scheduled_for,run_id,result_code)
 VALUES(v_state.schedule_id,v_state.next_fire_at,v_run,v_result);
 UPDATE ca_studio.scheduler_state SET enabled=(v_result IN ('QUEUED','SKIPPED_BUSY')),next_fire_at=CASE WHEN v_result IN ('QUEUED','SKIPPED_BUSY') THEN v_next ELSE NULL END,
    last_fire_at=v_state.next_fire_at WHERE schedule_id=v_state.schedule_id;
 RETURN jsonb_build_object('has_event',true,'schedule_id',v_state.schedule_id,'result',v_result,'run_id',v_run);
EXCEPTION WHEN data_exception THEN
    -- Invalid persisted definitions must not cause an unbounded scheduler loop.
    IF v_state.schedule_id IS NOT NULL THEN
        UPDATE ca_studio.scheduler_state SET enabled=false,next_fire_at=NULL WHERE schedule_id=v_state.schedule_id;
    END IF;
    RETURN jsonb_build_object('has_event',true,'schedule_id',v_state.schedule_id,'result','INVALID_SCHEDULE');
END
$tick$;
