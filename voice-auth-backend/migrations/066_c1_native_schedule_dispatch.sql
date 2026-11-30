-- Scheduler authorization and atomic one-slot dispatch; no worker is started here.
CREATE TABLE ca_studio.schedule_dispatch (
    schedule_id uuid NOT NULL REFERENCES ca_studio.scheduler_state(schedule_id),
    scheduled_for timestamptz NOT NULL,
    run_id uuid REFERENCES ca_studio.job_run(run_id),
    result_code text NOT NULL CHECK (result_code IN ('QUEUED','ACCESS_REVOKED','INVALID_SCHEDULE')),
    created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    PRIMARY KEY(schedule_id,scheduled_for)
);
REVOKE ALL ON ca_studio.schedule_dispatch FROM PUBLIC,coreanalytics_app;

CREATE FUNCTION ca_studio.c1_native_schedule_target_authorized(p_actor uuid,p_pipeline uuid,p_version integer)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $target$
DECLARE v_allowed boolean;
BEGIN
 SELECT EXISTS (
    SELECT 1 FROM ca_identity.user_account actor
    JOIN ca_studio.object_catalog c ON c.object_type='PIPELINE' AND c.object_id=p_pipeline AND c.object_status='NATIVE_DRAFT'
    JOIN ca_studio.object_owner owner ON (owner.object_type,owner.object_id)=(c.object_type,c.object_id)
    JOIN ca_studio.object_document d ON (d.object_type,d.object_id,d.version)=(c.object_type,c.object_id,p_version)
    WHERE actor.user_id=p_actor AND actor.is_active AND NOT actor.is_locked
      AND d.document->>'source'='POSTGRES_NATIVE' AND d.document->>'definition_state'='NATIVE_EXECUTABLE'
      AND ca_studio.c1_pipeline_direct_sources_ready(p_actor,d.document#>'{definition,graph}')
      AND EXISTS (SELECT 1 FROM ca_identity.user_group_member gm JOIN ca_identity.user_group g ON g.group_id=gm.group_id AND g.is_active
          JOIN ca_identity.group_menu_access access ON access.group_id=g.group_id AND access.can_view
          JOIN ca_identity.menu menu ON menu.menu_id=access.menu_id AND menu.is_active
          WHERE gm.user_id=p_actor AND menu.menu_code='DATA_STUDIO')
      AND (owner.owner_user_id=p_actor OR EXISTS (SELECT 1 FROM ca_studio.object_share s WHERE s.object_type='PIPELINE'
           AND s.object_id=p_pipeline AND s.access_role='EDITOR' AND ((s.principal_type='USER' AND s.principal_id=p_actor)
           OR (s.principal_type='GROUP' AND EXISTS (SELECT 1 FROM ca_identity.user_group_member gm
                JOIN ca_identity.user_group g ON g.group_id=gm.group_id AND g.is_active WHERE gm.user_id=p_actor AND gm.group_id=s.principal_id))))
        OR EXISTS (SELECT 1 FROM ca_identity.user_group_member gm JOIN ca_identity.user_group g ON g.group_id=gm.group_id AND g.is_active
                   JOIN ca_studio.object_admin_group a ON a.group_id=g.group_id WHERE gm.user_id=p_actor))
 ) INTO v_allowed;
 RETURN v_allowed;
EXCEPTION WHEN data_exception THEN RETURN false;
END
$target$;
REVOKE ALL ON FUNCTION ca_studio.c1_native_schedule_target_authorized(uuid,uuid,integer) FROM PUBLIC,coreanalytics_app;

CREATE FUNCTION ca_studio.c1_native_schedule_toggle(p_actor uuid,p_id uuid,p_enabled boolean,p_epoch bigint,p_nonce uuid,p_signature text)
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
 WHERE s.schedule_id=p_id AND c.object_status='NATIVE_SCHEDULE' AND s.target_type='PIPELINE' FOR UPDATE OF s;
 IF NOT FOUND THEN RETURN v_denied; END IF;
 IF v_state.enabled=p_enabled THEN
    RETURN jsonb_build_object('success',true,'schedule_id',p_id,'enabled',p_enabled,'next_run_at',v_state.next_fire_at);
 END IF;
 IF p_enabled THEN
    IF NOT ca_studio.c1_native_schedule_target_authorized(v_owner,v_state.target_id,(v_state.schedule_definition->>'pipeline_version')::integer) THEN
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
REVOKE ALL ON FUNCTION ca_studio.c1_native_schedule_toggle(uuid,uuid,boolean,bigint,uuid,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION ca_studio.c1_native_schedule_toggle(uuid,uuid,boolean,bigint,uuid,text) TO coreanalytics_app;

CREATE FUNCTION ca_studio.c1_native_schedule_tick()
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $tick$
DECLARE v_state ca_studio.scheduler_state%ROWTYPE;v_owner uuid;v_now timestamptz:=clock_timestamp();v_next timestamptz;
        v_run uuid;v_result text;v_version integer;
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
 ELSIF NOT ca_studio.c1_native_schedule_target_authorized(v_owner,v_state.target_id,v_version) THEN
    v_result:='ACCESS_REVOKED';
 ELSE
    v_run:=gen_random_uuid();v_result:='QUEUED';
    INSERT INTO ca_studio.job_run(run_id,object_type,object_id,requested_by,run_status,request_id,pipeline_version)
    VALUES(v_run,'PIPELINE',v_state.target_id,v_owner,'QUEUED',gen_random_uuid(),v_version);
 END IF;
 INSERT INTO ca_studio.schedule_dispatch(schedule_id,scheduled_for,run_id,result_code)
 VALUES(v_state.schedule_id,v_state.next_fire_at,v_run,v_result);
 UPDATE ca_studio.scheduler_state SET enabled=(v_result='QUEUED'),next_fire_at=CASE WHEN v_result='QUEUED' THEN v_next ELSE NULL END,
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
REVOKE ALL ON FUNCTION ca_studio.c1_native_schedule_tick() FROM PUBLIC,coreanalytics_app;
