BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE TABLE ca_studio.native_pipeline_archive (
    object_type varchar(16) NOT NULL DEFAULT 'PIPELINE' CHECK (object_type='PIPELINE'),
    pipeline_id uuid PRIMARY KEY,
    archived_at timestamptz NOT NULL DEFAULT now(),
    FOREIGN KEY (object_type,pipeline_id) REFERENCES ca_studio.object_catalog(object_type,object_id)
);
REVOKE ALL ON ca_studio.native_pipeline_archive FROM PUBLIC,coreanalytics_app,coreanalytics_pipeline_worker;

-- Keep the producing revision addressable by existing output datasets and downstream pipelines.
CREATE FUNCTION ca_studio.c1_guard_archived_pipeline()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $guard$
DECLARE pipeline uuid;
BEGIN
    IF TG_TABLE_NAME='scheduler_state' THEN
        IF NEW.target_type<>'PIPELINE' OR NOT NEW.enabled THEN RETURN NEW; END IF;
        pipeline := NEW.target_id;
    ELSE
        IF NEW.object_type<>'PIPELINE' THEN RETURN NEW; END IF;
        pipeline := NEW.object_id;
    END IF;
    -- Serialize with the archive operation even when no archive row exists yet.
    IF TG_TABLE_NAME<>'object_catalog' THEN
        PERFORM 1 FROM ca_studio.object_catalog
            WHERE object_type='PIPELINE' AND object_id=pipeline FOR SHARE;
    END IF;
    IF EXISTS (SELECT 1 FROM ca_studio.native_pipeline_archive WHERE pipeline_id=pipeline) THEN
        RAISE EXCEPTION USING ERRCODE='23514', CONSTRAINT='native_pipeline_archived',
            MESSAGE='PIPELINE_ARCHIVED';
    END IF;
    RETURN NEW;
END $guard$;
REVOKE ALL ON FUNCTION ca_studio.c1_guard_archived_pipeline() FROM PUBLIC,coreanalytics_app,coreanalytics_pipeline_worker;

CREATE TRIGGER c1_no_archived_pipeline_jobs BEFORE INSERT ON ca_studio.job_run
    FOR EACH ROW WHEN (NEW.object_type='PIPELINE' AND NEW.run_status IN ('QUEUED','RUNNING'))
    EXECUTE FUNCTION ca_studio.c1_guard_archived_pipeline();
CREATE TRIGGER c1_no_archived_pipeline_schedule BEFORE INSERT OR UPDATE OF target_id,target_type,enabled
    ON ca_studio.scheduler_state FOR EACH ROW EXECUTE FUNCTION ca_studio.c1_guard_archived_pipeline();
CREATE TRIGGER c1_no_archived_pipeline_edit BEFORE UPDATE OF current_version,object_name
    ON ca_studio.object_catalog FOR EACH ROW WHEN (NEW.object_type='PIPELINE')
    EXECUTE FUNCTION ca_studio.c1_guard_archived_pipeline();

CREATE FUNCTION ca_studio.c1_native_pipeline_archive(
    p_actor uuid,p_pipeline uuid,p_epoch bigint,p_nonce uuid,p_payload text,p_signature text
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $archive$
DECLARE
    signing_key bytea;
    signing_context text;
    scope jsonb;
    command jsonb;
    operation text;
    version integer;
    denied CONSTANT jsonb := '{"success":false,"code":"PIPELINE_ACCESS_DENIED"}';
BEGIN
    IF current_database()<>'coreanalytics' OR session_user<>'coreanalytics_app'
       OR p_actor IS NULL OR p_epoch IS NULL OR p_nonce IS NULL
       OR abs(extract(epoch FROM clock_timestamp())-p_epoch)>30
       OR p_payload IS NULL OR octet_length(p_payload)>256
       OR p_signature IS NULL OR p_signature !~ '^[a-f0-9]{64}$' THEN RETURN denied; END IF;

    SELECT secret INTO signing_key FROM ca_studio_preview.signing_secret WHERE singleton=1;
    signing_context := p_actor||'|PIPELINE|'||coalesce(p_pipeline::text,'*')||'|'||p_epoch||'|'||p_nonce;
    IF signing_key IS NULL OR encode(public.hmac(
        convert_to('studio-pipeline-archive-v1|'||signing_context||'|'||p_payload,'UTF8'),
        signing_key,'sha256'),'hex')<>p_signature THEN RETURN denied; END IF;

    command := p_payload::jsonb;
    operation := command->>'action';
    IF operation IS NULL OR operation NOT IN ('LIST','ARCHIVE','RESTORE')
       OR ((operation='LIST') IS DISTINCT FROM (p_pipeline IS NULL)) THEN RETURN denied; END IF;
    IF p_pipeline IS NOT NULL THEN
        PERFORM 1 FROM ca_studio.object_owner WHERE object_type='PIPELINE' AND object_id=p_pipeline FOR UPDATE;
    END IF;
    scope := ca_studio.c1_native_preview_read(p_actor,'PIPELINE',p_pipeline,p_epoch,p_nonce,
        encode(public.hmac(convert_to(signing_context,'UTF8'),signing_key,'sha256'),'hex'));
    IF scope->>'success' IS DISTINCT FROM 'true' THEN RETURN denied; END IF;
    IF operation='LIST' THEN
        RETURN jsonb_build_object('success',true,'data',(
            SELECT coalesce(jsonb_agg(jsonb_build_object(
                'pipeline_id',c.object_id,'pipeline_name',c.object_name,
                'version',c.current_version,'updated_at',c.updated_at,
                'can_archive',item->>'effective_role'='OWNER','archived',a.pipeline_id IS NOT NULL)
                ORDER BY c.updated_at DESC,c.object_id),'[]'::jsonb)
            FROM jsonb_array_elements(scope->'data') item
            JOIN ca_studio.object_catalog c ON c.object_type='PIPELINE' AND c.object_id=(item->>'object_id')::uuid
            LEFT JOIN ca_studio.native_pipeline_archive a ON a.pipeline_id=c.object_id
            WHERE c.object_status='NATIVE_DRAFT'
        ));
    END IF;

    IF scope#>>'{data,0,effective_role}' IS DISTINCT FROM 'OWNER' THEN RETURN denied; END IF;
    SELECT current_version INTO version FROM ca_studio.object_catalog
        WHERE object_type='PIPELINE' AND object_id=p_pipeline AND object_status='NATIVE_DRAFT' FOR UPDATE;
    IF NOT FOUND THEN RETURN denied; END IF;
    IF version IS DISTINCT FROM (command->>'expected_version')::integer THEN
        RETURN '{"success":false,"code":"PIPELINE_VERSION_CONFLICT"}';
    END IF;
    IF operation='ARCHIVE' THEN
        IF EXISTS (SELECT 1 FROM ca_studio.job_run WHERE object_type='PIPELINE' AND object_id=p_pipeline
                   AND run_status IN ('QUEUED','RUNNING')) THEN
            RETURN '{"success":false,"code":"PIPELINE_ARCHIVE_ACTIVE_RUN"}';
        END IF;
        IF EXISTS (SELECT 1 FROM ca_studio.scheduler_state WHERE target_type='PIPELINE' AND target_id=p_pipeline AND enabled) THEN
            RETURN '{"success":false,"code":"PIPELINE_ARCHIVE_ACTIVE_SCHEDULE"}';
        END IF;
    END IF;

    IF abs(extract(epoch FROM clock_timestamp())-p_epoch)>30 THEN RETURN denied; END IF;
    INSERT INTO ca_studio.access_request_nonce VALUES (p_nonce,to_timestamp(p_epoch+31))
        ON CONFLICT DO NOTHING;
    IF NOT FOUND THEN RETURN denied; END IF;
    DELETE FROM ca_studio.access_request_nonce WHERE nonce IN (
        SELECT nonce FROM ca_studio.access_request_nonce WHERE expires_at<clock_timestamp()
        ORDER BY expires_at LIMIT 100 FOR UPDATE SKIP LOCKED
    );
    IF operation='ARCHIVE' THEN
        INSERT INTO ca_studio.native_pipeline_archive(pipeline_id) VALUES (p_pipeline) ON CONFLICT DO NOTHING;
    ELSE
        DELETE FROM ca_studio.native_pipeline_archive WHERE pipeline_id=p_pipeline;
    END IF;
    IF FOUND THEN
        UPDATE ca_studio.object_catalog SET updated_at=clock_timestamp()
            WHERE object_type='PIPELINE' AND object_id=p_pipeline;
        INSERT INTO ca_studio.change_audit(actor_user_id,action,object_type,object_id,result_code)
            VALUES (p_actor,'PIPELINE_'||operation,'PIPELINE',p_pipeline,'OK');
    END IF;
    RETURN jsonb_build_object('success',true,'data',jsonb_build_object('archived',operation='ARCHIVE'));
END $archive$;
REVOKE ALL ON FUNCTION ca_studio.c1_native_pipeline_archive(uuid,uuid,bigint,uuid,text,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION ca_studio.c1_native_pipeline_archive(uuid,uuid,bigint,uuid,text,text) TO coreanalytics_app;
-- Preserve the existing LIST contract for API clients and pipeline selectors.
DO $list$
DECLARE
    definition text := pg_get_functiondef('ca_studio.c1_native_pipeline_draft(uuid,uuid,bigint,uuid,text,text)'::regprocedure);
    list_filter CONSTANT text := 'WHERE c.object_status=''NATIVE_DRAFT'';';
BEGIN
    IF length(definition)-length(replace(definition,list_filter,'')) <> length(list_filter) THEN
        RAISE EXCEPTION 'Unexpected native pipeline catalog definition';
    END IF;
    EXECUTE replace(definition,list_filter,
        'WHERE c.object_status=''NATIVE_DRAFT'' AND NOT EXISTS (SELECT 1 FROM ca_studio.native_pipeline_archive a WHERE a.pipeline_id=c.object_id);');
END $list$;
COMMIT;
