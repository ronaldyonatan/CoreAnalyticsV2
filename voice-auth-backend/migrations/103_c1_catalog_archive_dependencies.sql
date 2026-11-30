BEGIN;
SET LOCAL lock_timeout='5s';

CREATE TABLE ca_studio.native_connection_archive (
    connection_id uuid PRIMARY KEY REFERENCES ca_studio.connection_metadata(connection_id),
    archived_at timestamptz NOT NULL DEFAULT now()
);
REVOKE ALL ON ca_studio.native_connection_archive FROM PUBLIC,coreanalytics_app,coreanalytics_pipeline_worker;

CREATE FUNCTION ca_studio.c1_guard_dataset_archive()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $guard$
DECLARE dataset uuid; connection uuid; source_id text;
BEGIN
    IF TG_TABLE_NAME='native_dataset_archive' THEN
        dataset := CASE WHEN TG_OP='DELETE' THEN OLD.dataset_id ELSE NEW.dataset_id END;
        PERFORM 1 FROM ca_studio.object_catalog WHERE object_type='DATASET' AND object_id=dataset FOR UPDATE;
        IF TG_OP='DELETE' THEN
            SELECT connection_id INTO connection FROM ca_studio.dataset_source_binding WHERE dataset_id=dataset;
            PERFORM 1 FROM ca_studio.connection_metadata WHERE connection_id=connection FOR SHARE;
            IF EXISTS (SELECT 1 FROM ca_studio.native_connection_archive WHERE connection_id=connection) THEN
                RAISE EXCEPTION USING ERRCODE='23514', CONSTRAINT='dataset_connection_archived';
            END IF;
            RETURN OLD;
        END IF;
        IF EXISTS (
            SELECT 1 FROM ca_studio.object_catalog chart
            JOIN ca_studio.object_document doc ON (doc.object_type,doc.object_id,doc.version)
                =(chart.object_type,chart.object_id,chart.current_version)
            WHERE chart.object_type='CHART' AND chart.object_status='NATIVE_CHART'
              AND lower(coalesce(doc.document#>>'{config,dataset_id}',doc.document#>>'{definition,dataset_id}'))=dataset::text
        ) THEN
            RAISE EXCEPTION USING ERRCODE='23514', CONSTRAINT='dataset_used_by_chart';
        END IF;
        IF EXISTS (SELECT 1 FROM ca_studio.job_run WHERE object_type='DATASET' AND object_id=dataset AND run_status IN ('QUEUED','RUNNING'))
           OR EXISTS (SELECT 1 FROM ca_studio.scheduler_state WHERE target_type='DATASET' AND target_id=dataset AND enabled) THEN
            RAISE EXCEPTION USING ERRCODE='23514', CONSTRAINT='dataset_archive_active_run';
        END IF;
        RETURN NEW;
    END IF;

    IF TG_TABLE_NAME='object_document' THEN
        source_id := coalesce(NEW.document#>>'{config,dataset_id}',NEW.document#>>'{definition,dataset_id}');
        IF source_id ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
            dataset := source_id::uuid;
        END IF;
    ELSIF TG_TABLE_NAME='scheduler_state' THEN
        IF NEW.target_type<>'DATASET' OR NOT NEW.enabled THEN RETURN NEW; END IF;
        dataset := NEW.target_id;
    ELSE
        dataset := NEW.object_id;
    END IF;
    IF dataset IS NOT NULL THEN
        PERFORM 1 FROM ca_studio.object_catalog WHERE object_type='DATASET' AND object_id=dataset FOR SHARE;
        IF EXISTS (SELECT 1 FROM ca_studio.native_dataset_archive WHERE dataset_id=dataset) THEN
            RAISE EXCEPTION USING ERRCODE='23514', CONSTRAINT='native_dataset_archived';
        END IF;
    END IF;
    RETURN NEW;
END $guard$;
REVOKE ALL ON FUNCTION ca_studio.c1_guard_dataset_archive() FROM PUBLIC,coreanalytics_app,coreanalytics_pipeline_worker;
CREATE TRIGGER c1_check_dataset_archive BEFORE INSERT OR DELETE ON ca_studio.native_dataset_archive
    FOR EACH ROW EXECUTE FUNCTION ca_studio.c1_guard_dataset_archive();
CREATE TRIGGER c1_guard_chart_dataset BEFORE INSERT ON ca_studio.object_document FOR EACH ROW
    WHEN (NEW.object_type='CHART' AND NEW.document->>'source'='POSTGRES_NATIVE')
    EXECUTE FUNCTION ca_studio.c1_guard_dataset_archive();
CREATE TRIGGER c1_guard_archived_dataset_schedule BEFORE INSERT OR UPDATE OF target_type,target_id,enabled
    ON ca_studio.scheduler_state FOR EACH ROW EXECUTE FUNCTION ca_studio.c1_guard_dataset_archive();
CREATE TRIGGER c1_guard_archived_dataset_run BEFORE INSERT ON ca_studio.job_run FOR EACH ROW
    WHEN (NEW.object_type='DATASET' AND NEW.run_status IN ('QUEUED','RUNNING'))
    EXECUTE FUNCTION ca_studio.c1_guard_dataset_archive();

CREATE FUNCTION ca_studio.c1_guard_archived_connection()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $guard$
BEGIN
    IF TG_TABLE_NAME='dataset_source_binding' THEN
        PERFORM 1 FROM ca_studio.connection_metadata WHERE connection_id=NEW.connection_id FOR SHARE;
    END IF;
    IF EXISTS (SELECT 1 FROM ca_studio.native_connection_archive WHERE connection_id=NEW.connection_id) THEN
        RAISE EXCEPTION USING ERRCODE='23514', CONSTRAINT='native_connection_archived';
    END IF;
    RETURN NEW;
END $guard$;
REVOKE ALL ON FUNCTION ca_studio.c1_guard_archived_connection() FROM PUBLIC,coreanalytics_app,coreanalytics_pipeline_worker;
CREATE TRIGGER c1_guard_archived_dataset_connection BEFORE INSERT OR UPDATE OF connection_id
    ON ca_studio.dataset_source_binding FOR EACH ROW EXECUTE FUNCTION ca_studio.c1_guard_archived_connection();
CREATE TRIGGER c1_guard_archived_connection_status BEFORE UPDATE OF is_active
    ON ca_studio.connection_metadata FOR EACH ROW WHEN (NEW.is_active)
    EXECUTE FUNCTION ca_studio.c1_guard_archived_connection();

-- Reuse the signed owner check and direct dataset versioning. Materialized datasets
-- retain their source revision because published snapshots are tied to that revision.
DO $patch$
DECLARE
    ddl text := pg_get_functiondef('ca_studio.c1_native_dataset_management(uuid,uuid,bigint,uuid,text,text)'::regprocedure);
BEGIN
    IF strpos(ddl,'AND b.access_mode=''DIRECT''')=0 OR strpos(ddl,'next_version := catalog.current_version+1;')=0 THEN
        RAISE EXCEPTION 'Unexpected native dataset settings definition';
    END IF;
    ddl := replace(ddl,'AND b.access_mode=''DIRECT''','AND b.access_mode IN (''DIRECT'',''STORED'')');
    ddl := replace(ddl,'AND c.object_status=''NATIVE_DIRECT_DATASET'';',
        'AND c.object_status IN (''NATIVE_DIRECT_DATASET'',''NATIVE_STORED_DATASET'');');
    ddl := replace(ddl,'next_version := catalog.current_version+1;', $stored$
    IF catalog.object_status='NATIVE_STORED_DATASET' THEN
        IF operation='UPDATE' THEN RETURN denied; END IF;
        IF operation='ARCHIVE' THEN
            INSERT INTO ca_studio.native_dataset_archive(dataset_id) VALUES(p_dataset);
        ELSE
            DELETE FROM ca_studio.native_dataset_archive WHERE dataset_id=p_dataset;
        END IF;
        UPDATE ca_studio.object_catalog SET updated_at=clock_timestamp()
            WHERE object_type='DATASET' AND object_id=p_dataset;
        INSERT INTO ca_studio.change_audit(actor_user_id,action,object_type,object_id,result_code)
            VALUES(p_actor,'NATIVE_DATASET_'||operation,'DATASET',p_dataset,'OK');
        RETURN jsonb_build_object('success',true,'data',jsonb_build_object(
            'version',catalog.current_version,'archived',operation='ARCHIVE','updated_at',now()));
    END IF;
    next_version := catalog.current_version+1;$stored$);
    EXECUTE ddl;
END $patch$;

DO $patch$
DECLARE
    ddl text := pg_get_functiondef('ca_studio.c1_native_stored_dataset(uuid,uuid,bigint,uuid,text,text)'::regprocedure);
    list_filter constant text := 'WHERE c.object_status=''NATIVE_STORED_DATASET'' AND visible->>''effective_role'' IN (''OWNER'',''ADMIN'')';
BEGIN
    IF strpos(ddl,list_filter)=0 OR strpos(ddl,'''origin_type'',''NATIVE_STORED''')=0 THEN
        RAISE EXCEPTION 'Unexpected native stored dataset catalog';
    END IF;
    ddl := replace(ddl,'''origin_type'',''NATIVE_STORED''',
        '''origin_type'',''NATIVE_STORED'',''archived'',archived.dataset_id IS NOT NULL');
    ddl := replace(ddl,'FROM jsonb_array_elements(scope->''data'') visible',
        'FROM jsonb_array_elements(scope->''data'') visible
         LEFT JOIN ca_studio.native_dataset_archive archived ON archived.dataset_id=(visible->>''object_id'')::uuid');
    ddl := replace(ddl,list_filter,list_filter||
        ' AND (command->>''visibility''=''all'' OR (archived.dataset_id IS NOT NULL)=coalesce(command->>''visibility''=''archived'',false))');
    EXECUTE ddl;
END $patch$;

CREATE FUNCTION ca_studio.c1_native_connection_archive(
    p_actor uuid,p_connection uuid,p_epoch bigint,p_nonce uuid,p_payload text,p_signature text
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $archive$
DECLARE
    signing_key bytea; context text; scope jsonb; command jsonb; operation text; archived boolean; version integer;
    denied CONSTANT jsonb := '{"success":false,"code":"NATIVE_CONNECTION_ACCESS_DENIED"}';
BEGIN
    IF current_database()<>'coreanalytics' OR session_user<>'coreanalytics_app'
       OR p_actor IS NULL OR p_connection IS NULL OR p_epoch IS NULL OR p_nonce IS NULL
       OR abs(extract(epoch FROM clock_timestamp())-p_epoch)>30 OR p_payload IS NULL OR octet_length(p_payload)>256
       OR p_signature IS NULL OR p_signature !~ '^[a-f0-9]{64}$' THEN RETURN denied; END IF;
    SELECT secret INTO signing_key FROM ca_studio_preview.signing_secret WHERE singleton=1;
    context := p_actor||'|CONNECTION|'||p_connection||'|'||p_epoch||'|'||p_nonce;
    IF signing_key IS NULL OR encode(public.hmac(
        convert_to('studio-connection-archive-v1|'||context||'|'||p_payload,'UTF8'),
        signing_key,'sha256'),'hex')<>p_signature THEN RETURN denied; END IF;
    command := p_payload::jsonb;
    operation := command->>'action';
    IF operation IS NULL OR operation NOT IN ('ARCHIVE','RESTORE') THEN RETURN denied; END IF;
    PERFORM 1 FROM ca_studio.object_owner WHERE object_type='CONNECTION' AND object_id=p_connection FOR UPDATE;
    scope := ca_studio.c1_native_preview_read(p_actor,'CONNECTION',p_connection,p_epoch,p_nonce,
        encode(public.hmac(convert_to(context,'UTF8'),signing_key,'sha256'),'hex'));
    IF scope#>>'{data,0,effective_role}' IS DISTINCT FROM 'OWNER'
       OR scope#>>'{data,0,object_status}' IS DISTINCT FROM 'NATIVE_CONNECTION' THEN RETURN denied; END IF;
    PERFORM 1 FROM ca_studio.connection_metadata WHERE connection_id=p_connection FOR UPDATE;
    IF NOT FOUND THEN RETURN denied; END IF;
    SELECT current_version INTO version FROM ca_studio.object_catalog
        WHERE object_type='CONNECTION' AND object_id=p_connection;
    IF version IS DISTINCT FROM (command->>'expected_version')::integer THEN
        RETURN '{"success":false,"code":"NATIVE_CONNECTION_CHANGED"}';
    END IF;
    IF operation='ARCHIVE' AND EXISTS (
        SELECT 1 FROM ca_studio.dataset_source_binding binding
        JOIN ca_studio.object_catalog dataset ON dataset.object_type='DATASET' AND dataset.object_id=binding.dataset_id
             AND dataset.current_version=binding.source_document_version
        WHERE binding.connection_id=p_connection
          AND dataset.object_status IN ('NATIVE_DIRECT_DATASET','NATIVE_STORED_DATASET')
          AND NOT EXISTS (SELECT 1 FROM ca_studio.native_dataset_archive a WHERE a.dataset_id=binding.dataset_id)
    ) THEN RETURN '{"success":false,"code":"NATIVE_CONNECTION_USED_BY_DATASET"}'; END IF;
    IF operation='ARCHIVE' AND EXISTS (
        SELECT 1 FROM ca_studio.object_catalog pipeline
        JOIN ca_studio.object_document doc ON (doc.object_type,doc.object_id,doc.version)
          =(pipeline.object_type,pipeline.object_id,pipeline.current_version)
        WHERE pipeline.object_type='PIPELINE' AND pipeline.object_status='NATIVE_DRAFT'
          AND NOT EXISTS (SELECT 1 FROM ca_studio.native_pipeline_archive a WHERE a.pipeline_id=pipeline.object_id)
          AND (doc.document#>'{definition,graph,outputs}') @>
              jsonb_build_array(jsonb_build_object('destination',jsonb_build_object('connection_id',p_connection::text)))
    ) THEN RETURN '{"success":false,"code":"NATIVE_CONNECTION_USED_BY_PIPELINE"}'; END IF;
    IF abs(extract(epoch FROM clock_timestamp())-p_epoch)>30 THEN RETURN denied; END IF;
    INSERT INTO ca_studio.access_request_nonce VALUES(p_nonce,to_timestamp(p_epoch+31)) ON CONFLICT DO NOTHING;
    IF NOT FOUND THEN RETURN denied; END IF;
    DELETE FROM ca_studio.access_request_nonce WHERE nonce IN (
        SELECT nonce FROM ca_studio.access_request_nonce WHERE expires_at<clock_timestamp()
        ORDER BY expires_at LIMIT 100 FOR UPDATE SKIP LOCKED
    );
    archived := operation='ARCHIVE';
    IF archived THEN
        UPDATE ca_studio.connection_metadata SET is_active=false WHERE connection_id=p_connection AND is_active;
        INSERT INTO ca_studio.native_connection_archive VALUES(p_connection) ON CONFLICT DO NOTHING;
    ELSE
        DELETE FROM ca_studio.native_connection_archive WHERE connection_id=p_connection;
    END IF;
    IF FOUND THEN
        UPDATE ca_studio.object_catalog SET updated_at=clock_timestamp()
            WHERE object_type='CONNECTION' AND object_id=p_connection;
        INSERT INTO ca_studio.change_audit(actor_user_id,action,object_type,object_id,result_code)
            VALUES(p_actor,'CONNECTION_'||operation,'CONNECTION',p_connection,'OK');
    END IF;
    RETURN jsonb_build_object('success',true,'data',jsonb_build_object('archived',archived));
END $archive$;
REVOKE ALL ON FUNCTION ca_studio.c1_native_connection_archive(uuid,uuid,bigint,uuid,text,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION ca_studio.c1_native_connection_archive(uuid,uuid,bigint,uuid,text,text) TO coreanalytics_app;

DO $patch$
DECLARE
    ddl text := pg_get_functiondef('ca_studio.c1_native_connections(uuid,uuid,bigint,uuid,text,text)'::regprocedure);
    list_join constant text := 'JOIN ca_studio.object_catalog c ON c.object_type=''CONNECTION'' AND c.object_id=m.connection_id;';
BEGIN
    IF strpos(ddl,list_join)=0 THEN RAISE EXCEPTION 'Unexpected native connection catalog'; END IF;
    ddl := replace(ddl,'''connection_name'',c.object_name,','''connection_name'',c.object_name,''version'',c.current_version,');
    ddl := replace(ddl,list_join,rtrim(list_join,';')||
        ' LEFT JOIN ca_studio.native_connection_archive a ON a.connection_id=m.connection_id
          WHERE (a.connection_id IS NOT NULL)=coalesce(v_data->>''visibility''=''archived'',false);');
    ddl := replace(ddl,'SELECT * INTO v_existing FROM ca_studio.connection_metadata WHERE connection_id=p_id;',
        'SELECT * INTO v_existing FROM ca_studio.connection_metadata WHERE connection_id=p_id
          AND NOT EXISTS (SELECT 1 FROM ca_studio.native_connection_archive a WHERE a.connection_id=p_id);');
    EXECUTE ddl;
END $patch$;
COMMIT;
