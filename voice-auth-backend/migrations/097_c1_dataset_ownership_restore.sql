-- 097: Restore STORED ownership management and inherited ETL owner display.
-- Does not broaden snapshot or output read authorization; no ETL ACL mutations.
BEGIN;
SET LOCAL lock_timeout='5s';
SET LOCAL statement_timeout='30s';
DO $guard$
BEGIN
 IF current_database() <> 'coreanalytics' THEN RAISE EXCEPTION 'INVALID_DATABASE'; END IF;
 IF NOT EXISTS (SELECT 1 FROM pg_proc WHERE oid=to_regprocedure('ca_studio.c1_native_source_sharing(uuid,text,uuid,bigint,uuid,text,text)') AND prosrc IN ($oldbody$
DECLARE
    signing_key bytea;
    context text;
    command jsonb;
    item jsonb;
    role text;
    owner_id uuid;
    owner_name text;
    manages boolean;
    principal_kind text;
    search_text text;
    denied CONSTANT jsonb := '{"success":false,"code":"NATIVE_DATASET_ACCESS_DENIED"}';
BEGIN
    IF current_database()<>'coreanalytics' OR session_user<>'coreanalytics_app'
       OR p_actor IS NULL OR p_kind NOT IN ('CONNECTION','DATASET') OR p_id IS NULL
       OR p_epoch IS NULL OR p_nonce IS NULL OR abs(extract(epoch FROM clock_timestamp())-p_epoch)>30
       OR p_payload IS NULL OR octet_length(p_payload)>1024
       OR p_signature IS NULL OR p_signature !~ '^[a-f0-9]{64}$' THEN RETURN denied; END IF;
    SELECT secret INTO signing_key FROM ca_studio_preview.signing_secret WHERE singleton=1;
    context := p_actor||'|'||p_kind||'|'||p_id||'|'||p_epoch||'|'||p_nonce;
    IF signing_key IS NULL OR encode(public.hmac(convert_to('studio-source-sharing-v1|'||context||'|'||
        p_payload,'UTF8'),signing_key,'sha256'),'hex')<>p_signature THEN RETURN denied; END IF;
    command := p_payload::jsonb;
    item := ca_studio.c1_native_preview_read(p_actor,p_kind,p_id,p_epoch,p_nonce,
        encode(public.hmac(convert_to(context,'UTF8'),signing_key,'sha256'),'hex'))#>'{data,0}';
    role := item->>'effective_role';
    IF role IS NULL OR (p_kind='DATASET' AND item->>'object_status' IS DISTINCT FROM 'NATIVE_DIRECT_DATASET')
        OR (p_kind='CONNECTION' AND NOT EXISTS (
            SELECT 1 FROM ca_studio.connection_metadata WHERE connection_id=p_id)) THEN RETURN denied; END IF;
    owner_id := (item->>'owner_user_id')::uuid;
    manages := role IN ('OWNER','ADMIN');
    IF command->>'action'='GET' THEN
        SELECT coalesce(nullif(display_name,''),username) INTO owner_name
            FROM ca_identity.user_account WHERE user_id=owner_id;
        RETURN jsonb_build_object('success',true,'data',jsonb_build_object(
            'owner_name',owner_name,'effective_role',role,'can_manage',manages,
            'shares',(SELECT coalesce(jsonb_agg(jsonb_build_object(
                'id',s.principal_id,'kind',s.principal_type,'access_role',s.access_role,
                'name',coalesce(nullif(u.display_name,''),u.username,g.group_name,s.principal_id::text))
                ORDER BY s.granted_at,s.principal_id),'[]'::jsonb)
                FROM ca_studio.object_share s
                LEFT JOIN ca_identity.user_account u ON s.principal_type='USER' AND u.user_id=s.principal_id
                LEFT JOIN ca_identity.user_group g ON s.principal_type='GROUP' AND g.group_id=s.principal_id
                WHERE manages AND s.object_type=p_kind AND s.object_id=p_id)));
    END IF;
    IF command->>'action' IS DISTINCT FROM 'DIRECTORY' OR NOT manages THEN RETURN denied; END IF;
    principal_kind := command->>'principal_type';
    search_text := lower(btrim(command->>'search'));
    IF coalesce(principal_kind,'') NOT IN ('USER','GROUP') OR
        coalesce(length(search_text),0) NOT BETWEEN 2 AND 100 THEN RETURN denied; END IF;
    RETURN jsonb_build_object('success',true,'data',(
        SELECT coalesce(jsonb_agg(jsonb_build_object('id',id,'kind',principal_kind,'name',name)
                          ORDER BY name,id),'[]'::jsonb)
        FROM (
            SELECT user_id AS id,concat_ws(' · ',nullif(display_name,username),username) AS name
            FROM ca_identity.user_account
            WHERE principal_kind='USER' AND user_id<>owner_id AND is_active AND NOT is_locked
                AND strpos(lower(concat_ws(' ',display_name,username)),search_text)>0
            UNION ALL
            SELECT group_id,group_name FROM ca_identity.user_group
            WHERE principal_kind='GROUP' AND is_active
                AND strpos(lower(concat_ws(' ',group_name,group_code)),search_text)>0
            ORDER BY name,id LIMIT 20
        ) recipients));
EXCEPTION WHEN data_exception THEN RETURN denied;
END
$oldbody$,$newbody$
DECLARE
    signing_key bytea;
    context text;
    command jsonb;
    item jsonb;
    role text;
    owner_id uuid;
    owner_name text;
    manages boolean;
    principal_kind text;
    search_text text;
    denied CONSTANT jsonb := '{"success":false,"code":"NATIVE_DATASET_ACCESS_DENIED"}';
BEGIN
    IF current_database()<>'coreanalytics' OR session_user<>'coreanalytics_app'
       OR p_actor IS NULL OR p_kind NOT IN ('CONNECTION','DATASET') OR p_id IS NULL
       OR p_epoch IS NULL OR p_nonce IS NULL OR abs(extract(epoch FROM clock_timestamp())-p_epoch)>30
       OR p_payload IS NULL OR octet_length(p_payload)>1024
       OR p_signature IS NULL OR p_signature !~ '^[a-f0-9]{64}$' THEN RETURN denied; END IF;
    SELECT secret INTO signing_key FROM ca_studio_preview.signing_secret WHERE singleton=1;
    context := p_actor||'|'||p_kind||'|'||p_id||'|'||p_epoch||'|'||p_nonce;
    IF signing_key IS NULL OR encode(public.hmac(convert_to('studio-source-sharing-v1|'||context||'|'||
        p_payload,'UTF8'),signing_key,'sha256'),'hex')<>p_signature THEN RETURN denied; END IF;
    command := p_payload::jsonb;
    item := ca_studio.c1_native_preview_read(p_actor,p_kind,p_id,p_epoch,p_nonce,
        encode(public.hmac(convert_to(context,'UTF8'),signing_key,'sha256'),'hex'))#>'{data,0}';
    role := item->>'effective_role';
    IF role IS NULL OR (p_kind='DATASET' AND coalesce(item->>'object_status','') NOT IN ('NATIVE_DIRECT_DATASET','NATIVE_STORED_DATASET'))
        OR (p_kind='CONNECTION' AND NOT EXISTS (
            SELECT 1 FROM ca_studio.connection_metadata WHERE connection_id=p_id)) THEN RETURN denied; END IF;
    owner_id := (item->>'owner_user_id')::uuid;
    manages := role IN ('OWNER','ADMIN');
    IF command->>'action'='GET' THEN
        SELECT coalesce(nullif(display_name,''),username) INTO owner_name
            FROM ca_identity.user_account WHERE user_id=owner_id;
        RETURN jsonb_build_object('success',true,'data',jsonb_build_object(
            'owner_name',owner_name,'effective_role',role,'can_manage',manages,
            'shares',(SELECT coalesce(jsonb_agg(jsonb_build_object(
                'id',s.principal_id,'kind',s.principal_type,'access_role',s.access_role,
                'name',coalesce(nullif(u.display_name,''),u.username,g.group_name,s.principal_id::text))
                ORDER BY s.granted_at,s.principal_id),'[]'::jsonb)
                FROM ca_studio.object_share s
                LEFT JOIN ca_identity.user_account u ON s.principal_type='USER' AND u.user_id=s.principal_id
                LEFT JOIN ca_identity.user_group g ON s.principal_type='GROUP' AND g.group_id=s.principal_id
                WHERE manages AND s.object_type=p_kind AND s.object_id=p_id)));
    END IF;
    IF command->>'action' IS DISTINCT FROM 'DIRECTORY' OR NOT manages THEN RETURN denied; END IF;
    principal_kind := command->>'principal_type';
    search_text := lower(btrim(command->>'search'));
    IF coalesce(principal_kind,'') NOT IN ('USER','GROUP') OR
        coalesce(length(search_text),0) NOT BETWEEN 2 AND 100 THEN RETURN denied; END IF;
    RETURN jsonb_build_object('success',true,'data',(
        SELECT coalesce(jsonb_agg(jsonb_build_object('id',id,'kind',principal_kind,'name',name)
                          ORDER BY name,id),'[]'::jsonb)
        FROM (
            SELECT user_id AS id,concat_ws(' · ',nullif(display_name,username),username) AS name
            FROM ca_identity.user_account
            WHERE principal_kind='USER' AND user_id<>owner_id AND is_active AND NOT is_locked
                AND strpos(lower(concat_ws(' ',display_name,username)),search_text)>0
            UNION ALL
            SELECT group_id,group_name FROM ca_identity.user_group
            WHERE principal_kind='GROUP' AND is_active
                AND strpos(lower(concat_ws(' ',group_name,group_code)),search_text)>0
            ORDER BY name,id LIMIT 20
        ) recipients));
EXCEPTION WHEN data_exception THEN RETURN denied;
END
$newbody$)) THEN RAISE EXCEPTION 'SOURCE_CHANGED: c1_native_source_sharing(uuid,text,uuid,bigint,uuid,text,text)'; END IF;
 IF NOT EXISTS (SELECT 1 FROM pg_proc WHERE oid=to_regprocedure('ca_studio.c1_native_stored_dataset(uuid,uuid,bigint,uuid,text,text)') AND prosrc IN ($oldbody$
DECLARE
    signing_key bytea;
    signing_context text;
    command jsonb;
    operation text;
    scope jsonb;
    selected_connection uuid;
    connection_version integer;
    dataset_name text;
    refresh_request uuid;
    source_context jsonb;
    snapshot jsonb;
    job ca_studio.job_run%ROWTYPE;
    denied CONSTANT jsonb := '{"success":false,"code":"NATIVE_DATASET_ACCESS_DENIED"}';
BEGIN
    IF current_database()<>'coreanalytics' OR session_user<>'coreanalytics_app'
       OR p_actor IS NULL OR p_epoch IS NULL OR p_nonce IS NULL
       OR abs(extract(epoch FROM clock_timestamp())-p_epoch)>30
       OR p_payload IS NULL OR octet_length(p_payload)>16000
       OR p_signature IS NULL OR p_signature !~ '^[a-f0-9]{64}$' THEN RETURN denied; END IF;
    SELECT secret INTO signing_key FROM ca_studio_preview.signing_secret WHERE singleton=1;
    signing_context := p_actor||'|DATASET|'||coalesce(p_dataset::text,'*')||'|'||p_epoch||'|'||p_nonce;
    IF signing_key IS NULL OR encode(public.hmac(
        convert_to('studio-native-stored-v1|'||signing_context||'|'||p_payload,'UTF8'),
        signing_key,'sha256'),'hex')<>p_signature THEN RETURN denied; END IF;
    command := p_payload::jsonb;
    operation := command->>'action';
    IF operation IS NULL OR operation NOT IN ('LIST','CREATE','REFRESH','SNAPSHOT')
       OR ((operation='LIST') IS DISTINCT FROM (p_dataset IS NULL)) THEN RETURN denied; END IF;

    IF operation='LIST' THEN
        scope := ca_studio.c1_native_preview_read(p_actor,'DATASET',NULL,p_epoch,p_nonce,
            encode(public.hmac(convert_to(signing_context,'UTF8'),signing_key,'sha256'),'hex'));
        IF scope->>'success' IS DISTINCT FROM 'true' THEN RETURN denied; END IF;
        RETURN jsonb_build_object('success',true,'data',(
            SELECT coalesce(jsonb_agg(jsonb_build_object(
                'dataset_id',c.object_id,'dataset_name',c.object_name,'effective_role',visible->>'effective_role',
                'description',coalesce(d.document->>'description',''),
                'created_at',c.created_at,'connection_id',b.connection_id,'connection_name',conn.object_name,
                'connector_type',m.connector_type,'source_schema',b.source_schema,'source_name',b.source_name,
                'source_type',b.source_type,'access_mode','STORED','origin_type','NATIVE_STORED',
                'storage_status',CASE WHEN published.snapshot IS NULL THEN 'NOT_READY' ELSE 'READY' END,
                'row_count',published.snapshot->'row_count','last_ingested_at',published.snapshot->'finished_at',
                'refresh_status',last_job.run_status,'refresh_error',last_job.error_code
            ) ORDER BY c.created_at DESC,c.object_id),'[]'::jsonb)
            FROM jsonb_array_elements(scope->'data') visible
            JOIN ca_studio.object_catalog c ON c.object_type='DATASET' AND c.object_id=(visible->>'object_id')::uuid
            JOIN ca_studio.object_document d ON (d.object_type,d.object_id,d.version)=(c.object_type,c.object_id,c.current_version)
            JOIN ca_studio.dataset_source_binding b ON b.dataset_id=c.object_id AND b.source_document_version=d.version
            JOIN ca_studio.object_catalog conn ON conn.object_type='CONNECTION' AND conn.object_id=b.connection_id
            JOIN ca_studio.connection_metadata m ON m.connection_id=b.connection_id
            LEFT JOIN LATERAL (
                SELECT ca_studio.c1_native_stored_snapshot(c.object_id) AS snapshot
                WHERE ca_studio.c1_pipeline_input_context(p_actor,c.object_id,true) IS NOT NULL
                OFFSET 0
            ) published ON true
            LEFT JOIN LATERAL (
                SELECT j.run_status,j.error_code FROM ca_studio.job_run j
                WHERE j.object_type='DATASET' AND j.object_id=c.object_id
                ORDER BY j.submitted_at DESC,j.run_id DESC LIMIT 1
            ) last_job ON true
            WHERE c.object_status='NATIVE_STORED_DATASET' AND visible->>'effective_role' IN ('OWNER','ADMIN')
        ));
    END IF;

    IF operation='CREATE' THEN
        selected_connection := (command->>'connection_id')::uuid;
        connection_version := (command->>'connection_version')::integer;
        dataset_name := btrim(command->>'dataset_name');
        IF selected_connection IS NULL OR coalesce(connection_version,0)<1
           OR coalesce(length(dataset_name),0) NOT BETWEEN 1 AND 150
           OR length(command->>'description')>1000
           OR coalesce(command->>'source_type','') NOT IN ('BASE TABLE','VIEW')
           OR coalesce(length(btrim(command->>'source_schema')),0) NOT BETWEEN 1 AND 255
           OR coalesce(length(btrim(command->>'source_name')),0) NOT BETWEEN 1 AND 255 THEN
            RETURN '{"success":false,"code":"DATASET_SOURCE_INVALID"}';
        END IF;
        PERFORM 1 FROM ca_studio.object_owner WHERE object_type='CONNECTION' AND object_id=selected_connection FOR SHARE;
        signing_context := p_actor||'|CONNECTION|'||selected_connection||'|'||p_epoch||'|'||p_nonce;
        scope := ca_studio.c1_native_connection_runtime(p_actor,selected_connection,p_epoch,p_nonce,'CHECK_SOURCE',connection_version,
            encode(public.hmac(convert_to('studio-runtime-v1|'||signing_context||'|CHECK_SOURCE|'||connection_version,
                'UTF8'),signing_key,'sha256'),'hex'));
        IF scope->>'success' IS DISTINCT FROM 'true' THEN RETURN scope; END IF;
        IF NOT EXISTS (SELECT 1 FROM ca_studio.connection_metadata m WHERE m.connection_id=selected_connection
                       AND m.connector_type IN ('postgresql','sqlserver')) THEN RETURN denied; END IF;
        PERFORM pg_advisory_xact_lock(44111,hashtext(lower(dataset_name)));
        IF EXISTS (SELECT 1 FROM ca_studio.object_catalog WHERE object_type='DATASET'
            AND object_status='NATIVE_STORED_DATASET' AND lower(object_name)=lower(dataset_name)) THEN
            RETURN '{"success":false,"code":"NATIVE_DATASET_DUPLICATE"}';
        END IF;
    ELSE
        IF operation='REFRESH' THEN
            PERFORM 1 FROM ca_studio.object_owner WHERE object_type='DATASET' AND object_id=p_dataset FOR UPDATE;
        END IF;
        source_context := ca_studio.c1_pipeline_input_context(p_actor,p_dataset,true);
        IF source_context IS NULL THEN RETURN denied; END IF;
        IF operation='SNAPSHOT' THEN
            snapshot := ca_studio.c1_native_stored_snapshot(p_dataset);
            IF snapshot IS NULL THEN RETURN '{"success":false,"code":"STORED_SNAPSHOT_NOT_READY"}'; END IF;
            RETURN jsonb_build_object('success',true,'data',snapshot);
        END IF;
        refresh_request := (command->>'request_id')::uuid;
        IF refresh_request IS NULL THEN RETURN denied; END IF;
        PERFORM pg_advisory_xact_lock(hashtext(p_actor::text),hashtext(refresh_request::text));
        SELECT j.* INTO job FROM ca_studio.job_run j WHERE j.requested_by=p_actor AND j.request_id=refresh_request;
        IF FOUND THEN
            IF job.object_type<>'DATASET' OR job.object_id<>p_dataset THEN
                RETURN '{"success":false,"code":"DATASET_REFRESH_REQUEST_CONFLICT"}';
            END IF;
        ELSE
            SELECT j.* INTO job FROM ca_studio.job_run j
            WHERE j.object_type='DATASET' AND j.object_id=p_dataset AND j.pipeline_version IS NOT NULL
              AND j.run_status IN ('QUEUED','RUNNING');
        END IF;
        IF job.run_id IS NOT NULL THEN
            RETURN jsonb_build_object('success',true,'data',jsonb_build_object('run_id',job.run_id,'run_status',job.run_status));
        END IF;
    END IF;

    IF abs(extract(epoch FROM clock_timestamp())-p_epoch)>30 THEN RETURN denied; END IF;
    INSERT INTO ca_studio.access_request_nonce VALUES(p_nonce,to_timestamp(p_epoch+31)) ON CONFLICT DO NOTHING;
    IF NOT FOUND THEN RETURN denied; END IF;
    DELETE FROM ca_studio.access_request_nonce WHERE nonce IN (
        SELECT nonce FROM ca_studio.access_request_nonce WHERE expires_at<clock_timestamp()
        ORDER BY expires_at LIMIT 100 FOR UPDATE SKIP LOCKED
    );

    IF operation='CREATE' THEN
        INSERT INTO ca_studio.object_catalog(object_type,object_id,object_name,object_status,created_by)
        VALUES('DATASET',p_dataset,dataset_name,'NATIVE_STORED_DATASET',p_actor);
        INSERT INTO ca_studio.object_owner(object_type,object_id,owner_user_id) VALUES('DATASET',p_dataset,p_actor);
        INSERT INTO ca_studio.object_document(object_type,object_id,version,document,created_by)
        VALUES('DATASET',p_dataset,1,jsonb_build_object(
            'source','POSTGRES_NATIVE','definition_state','NATIVE_STORED_INGEST','source_version',1,
            'description',coalesce(command->>'description',''),'definition',jsonb_build_object(
                'nodes','[
                    {"id":"input","type":"pipeline","position":{"x":0,"y":0},"data":{"label":"Input Dataset"}},
                    {"id":"output","type":"pipeline","position":{"x":300,"y":0},"data":{"label":"Output Dataset"}}
                ]'::jsonb,'edges','[{"id":"edge","source":"input","target":"output"}]'::jsonb,'graph',jsonb_build_object(
                    'sources',jsonb_build_array(jsonb_build_object('id','input','kind','dataset','dataset_id',p_dataset)),
                    'nodes','[]'::jsonb,'outputs',jsonb_build_array(jsonb_build_object(
                        'id','output','name',dataset_name,'input','{"node":"input","port":"main"}'::jsonb))))),p_actor);
        INSERT INTO ca_studio.dataset_source_binding(dataset_id,source_document_version,connection_id,
            access_mode,source_kind,source_schema,source_name,source_type)
        VALUES(p_dataset,1,selected_connection,'STORED','RELATION',command->>'source_schema',
            command->>'source_name',command->>'source_type');
        INSERT INTO ca_studio.change_audit(actor_user_id,action,object_type,object_id,result_code)
        VALUES(p_actor,'NATIVE_STORED_CREATE','DATASET',p_dataset,'OK');
        RETURN jsonb_build_object('success',true,'data',jsonb_build_object('dataset_id',p_dataset));
    END IF;

    INSERT INTO ca_studio.job_run(run_id,object_type,object_id,requested_by,run_status,request_id,pipeline_version)
    VALUES(gen_random_uuid(),'DATASET',p_dataset,p_actor,'QUEUED',refresh_request,(source_context->>'dataset_version')::integer)
    RETURNING * INTO job;
    RETURN jsonb_build_object('success',true,'data',jsonb_build_object('run_id',job.run_id,'run_status',job.run_status));
EXCEPTION WHEN data_exception THEN RETURN denied;
END
$oldbody$,$newbody$
DECLARE
    signing_key bytea;
    signing_context text;
    command jsonb;
    operation text;
    scope jsonb;
    selected_connection uuid;
    connection_version integer;
    dataset_name text;
    refresh_request uuid;
    source_context jsonb;
    snapshot jsonb;
    job ca_studio.job_run%ROWTYPE;
    denied CONSTANT jsonb := '{"success":false,"code":"NATIVE_DATASET_ACCESS_DENIED"}';
BEGIN
    IF current_database()<>'coreanalytics' OR session_user<>'coreanalytics_app'
       OR p_actor IS NULL OR p_epoch IS NULL OR p_nonce IS NULL
       OR abs(extract(epoch FROM clock_timestamp())-p_epoch)>30
       OR p_payload IS NULL OR octet_length(p_payload)>16000
       OR p_signature IS NULL OR p_signature !~ '^[a-f0-9]{64}$' THEN RETURN denied; END IF;
    SELECT secret INTO signing_key FROM ca_studio_preview.signing_secret WHERE singleton=1;
    signing_context := p_actor||'|DATASET|'||coalesce(p_dataset::text,'*')||'|'||p_epoch||'|'||p_nonce;
    IF signing_key IS NULL OR encode(public.hmac(
        convert_to('studio-native-stored-v1|'||signing_context||'|'||p_payload,'UTF8'),
        signing_key,'sha256'),'hex')<>p_signature THEN RETURN denied; END IF;
    command := p_payload::jsonb;
    operation := command->>'action';
    IF operation IS NULL OR operation NOT IN ('LIST','CREATE','REFRESH','SNAPSHOT')
       OR ((operation='LIST') IS DISTINCT FROM (p_dataset IS NULL)) THEN RETURN denied; END IF;

    IF operation='LIST' THEN
        scope := ca_studio.c1_native_preview_read(p_actor,'DATASET',NULL,p_epoch,p_nonce,
            encode(public.hmac(convert_to(signing_context,'UTF8'),signing_key,'sha256'),'hex'));
        IF scope->>'success' IS DISTINCT FROM 'true' THEN RETURN denied; END IF;
        RETURN jsonb_build_object('success',true,'data',(
            SELECT coalesce(jsonb_agg(jsonb_build_object(
                'dataset_id',c.object_id,'dataset_name',c.object_name,'effective_role',visible->>'effective_role',
                'owner_name',(SELECT coalesce(nullif(u.display_name,''),u.username) FROM ca_identity.user_account u WHERE u.user_id=(visible->>'owner_user_id')::uuid),
                'description',coalesce(d.document->>'description',''),
                'created_at',c.created_at,'connection_id',b.connection_id,'connection_name',conn.object_name,
                'connector_type',m.connector_type,'source_schema',b.source_schema,'source_name',b.source_name,
                'source_type',b.source_type,'access_mode','STORED','origin_type','NATIVE_STORED',
                'storage_status',CASE WHEN published.snapshot IS NULL THEN 'NOT_READY' ELSE 'READY' END,
                'row_count',published.snapshot->'row_count','last_ingested_at',published.snapshot->'finished_at',
                'refresh_status',last_job.run_status,'refresh_error',last_job.error_code
            ) ORDER BY c.created_at DESC,c.object_id),'[]'::jsonb)
            FROM jsonb_array_elements(scope->'data') visible
            JOIN ca_studio.object_catalog c ON c.object_type='DATASET' AND c.object_id=(visible->>'object_id')::uuid
            JOIN ca_studio.object_document d ON (d.object_type,d.object_id,d.version)=(c.object_type,c.object_id,c.current_version)
            JOIN ca_studio.dataset_source_binding b ON b.dataset_id=c.object_id AND b.source_document_version=d.version
            JOIN ca_studio.object_catalog conn ON conn.object_type='CONNECTION' AND conn.object_id=b.connection_id
            JOIN ca_studio.connection_metadata m ON m.connection_id=b.connection_id
            LEFT JOIN LATERAL (
                SELECT ca_studio.c1_native_stored_snapshot(c.object_id) AS snapshot
                WHERE ca_studio.c1_pipeline_input_context(p_actor,c.object_id,true) IS NOT NULL
                OFFSET 0
            ) published ON true
            LEFT JOIN LATERAL (
                SELECT j.run_status,j.error_code FROM ca_studio.job_run j
                WHERE j.object_type='DATASET' AND j.object_id=c.object_id
                ORDER BY j.submitted_at DESC,j.run_id DESC LIMIT 1
            ) last_job ON true
            WHERE c.object_status='NATIVE_STORED_DATASET' AND visible->>'effective_role' IN ('OWNER','ADMIN')
        ));
    END IF;

    IF operation='CREATE' THEN
        selected_connection := (command->>'connection_id')::uuid;
        connection_version := (command->>'connection_version')::integer;
        dataset_name := btrim(command->>'dataset_name');
        IF selected_connection IS NULL OR coalesce(connection_version,0)<1
           OR coalesce(length(dataset_name),0) NOT BETWEEN 1 AND 150
           OR length(command->>'description')>1000
           OR coalesce(command->>'source_type','') NOT IN ('BASE TABLE','VIEW')
           OR coalesce(length(btrim(command->>'source_schema')),0) NOT BETWEEN 1 AND 255
           OR coalesce(length(btrim(command->>'source_name')),0) NOT BETWEEN 1 AND 255 THEN
            RETURN '{"success":false,"code":"DATASET_SOURCE_INVALID"}';
        END IF;
        PERFORM 1 FROM ca_studio.object_owner WHERE object_type='CONNECTION' AND object_id=selected_connection FOR SHARE;
        signing_context := p_actor||'|CONNECTION|'||selected_connection||'|'||p_epoch||'|'||p_nonce;
        scope := ca_studio.c1_native_connection_runtime(p_actor,selected_connection,p_epoch,p_nonce,'CHECK_SOURCE',connection_version,
            encode(public.hmac(convert_to('studio-runtime-v1|'||signing_context||'|CHECK_SOURCE|'||connection_version,
                'UTF8'),signing_key,'sha256'),'hex'));
        IF scope->>'success' IS DISTINCT FROM 'true' THEN RETURN scope; END IF;
        IF NOT EXISTS (SELECT 1 FROM ca_studio.connection_metadata m WHERE m.connection_id=selected_connection
                       AND m.connector_type IN ('postgresql','sqlserver')) THEN RETURN denied; END IF;
        PERFORM pg_advisory_xact_lock(44111,hashtext(lower(dataset_name)));
        IF EXISTS (SELECT 1 FROM ca_studio.object_catalog WHERE object_type='DATASET'
            AND object_status='NATIVE_STORED_DATASET' AND lower(object_name)=lower(dataset_name)) THEN
            RETURN '{"success":false,"code":"NATIVE_DATASET_DUPLICATE"}';
        END IF;
    ELSE
        IF operation='REFRESH' THEN
            PERFORM 1 FROM ca_studio.object_owner WHERE object_type='DATASET' AND object_id=p_dataset FOR UPDATE;
        END IF;
        source_context := ca_studio.c1_pipeline_input_context(p_actor,p_dataset,true);
        IF source_context IS NULL THEN RETURN denied; END IF;
        IF operation='SNAPSHOT' THEN
            snapshot := ca_studio.c1_native_stored_snapshot(p_dataset);
            IF snapshot IS NULL THEN RETURN '{"success":false,"code":"STORED_SNAPSHOT_NOT_READY"}'; END IF;
            RETURN jsonb_build_object('success',true,'data',snapshot);
        END IF;
        refresh_request := (command->>'request_id')::uuid;
        IF refresh_request IS NULL THEN RETURN denied; END IF;
        PERFORM pg_advisory_xact_lock(hashtext(p_actor::text),hashtext(refresh_request::text));
        SELECT j.* INTO job FROM ca_studio.job_run j WHERE j.requested_by=p_actor AND j.request_id=refresh_request;
        IF FOUND THEN
            IF job.object_type<>'DATASET' OR job.object_id<>p_dataset THEN
                RETURN '{"success":false,"code":"DATASET_REFRESH_REQUEST_CONFLICT"}';
            END IF;
        ELSE
            SELECT j.* INTO job FROM ca_studio.job_run j
            WHERE j.object_type='DATASET' AND j.object_id=p_dataset AND j.pipeline_version IS NOT NULL
              AND j.run_status IN ('QUEUED','RUNNING');
        END IF;
        IF job.run_id IS NOT NULL THEN
            RETURN jsonb_build_object('success',true,'data',jsonb_build_object('run_id',job.run_id,'run_status',job.run_status));
        END IF;
    END IF;

    IF abs(extract(epoch FROM clock_timestamp())-p_epoch)>30 THEN RETURN denied; END IF;
    INSERT INTO ca_studio.access_request_nonce VALUES(p_nonce,to_timestamp(p_epoch+31)) ON CONFLICT DO NOTHING;
    IF NOT FOUND THEN RETURN denied; END IF;
    DELETE FROM ca_studio.access_request_nonce WHERE nonce IN (
        SELECT nonce FROM ca_studio.access_request_nonce WHERE expires_at<clock_timestamp()
        ORDER BY expires_at LIMIT 100 FOR UPDATE SKIP LOCKED
    );

    IF operation='CREATE' THEN
        INSERT INTO ca_studio.object_catalog(object_type,object_id,object_name,object_status,created_by)
        VALUES('DATASET',p_dataset,dataset_name,'NATIVE_STORED_DATASET',p_actor);
        INSERT INTO ca_studio.object_owner(object_type,object_id,owner_user_id) VALUES('DATASET',p_dataset,p_actor);
        INSERT INTO ca_studio.object_document(object_type,object_id,version,document,created_by)
        VALUES('DATASET',p_dataset,1,jsonb_build_object(
            'source','POSTGRES_NATIVE','definition_state','NATIVE_STORED_INGEST','source_version',1,
            'description',coalesce(command->>'description',''),'definition',jsonb_build_object(
                'nodes','[
                    {"id":"input","type":"pipeline","position":{"x":0,"y":0},"data":{"label":"Input Dataset"}},
                    {"id":"output","type":"pipeline","position":{"x":300,"y":0},"data":{"label":"Output Dataset"}}
                ]'::jsonb,'edges','[{"id":"edge","source":"input","target":"output"}]'::jsonb,'graph',jsonb_build_object(
                    'sources',jsonb_build_array(jsonb_build_object('id','input','kind','dataset','dataset_id',p_dataset)),
                    'nodes','[]'::jsonb,'outputs',jsonb_build_array(jsonb_build_object(
                        'id','output','name',dataset_name,'input','{"node":"input","port":"main"}'::jsonb))))),p_actor);
        INSERT INTO ca_studio.dataset_source_binding(dataset_id,source_document_version,connection_id,
            access_mode,source_kind,source_schema,source_name,source_type)
        VALUES(p_dataset,1,selected_connection,'STORED','RELATION',command->>'source_schema',
            command->>'source_name',command->>'source_type');
        INSERT INTO ca_studio.change_audit(actor_user_id,action,object_type,object_id,result_code)
        VALUES(p_actor,'NATIVE_STORED_CREATE','DATASET',p_dataset,'OK');
        RETURN jsonb_build_object('success',true,'data',jsonb_build_object('dataset_id',p_dataset));
    END IF;

    INSERT INTO ca_studio.job_run(run_id,object_type,object_id,requested_by,run_status,request_id,pipeline_version)
    VALUES(gen_random_uuid(),'DATASET',p_dataset,p_actor,'QUEUED',refresh_request,(source_context->>'dataset_version')::integer)
    RETURNING * INTO job;
    RETURN jsonb_build_object('success',true,'data',jsonb_build_object('run_id',job.run_id,'run_status',job.run_status));
EXCEPTION WHEN data_exception THEN RETURN denied;
END
$newbody$)) THEN RAISE EXCEPTION 'SOURCE_CHANGED: c1_native_stored_dataset(uuid,uuid,bigint,uuid,text,text)'; END IF;
 IF NOT EXISTS (SELECT 1 FROM pg_proc WHERE oid=to_regprocedure('ca_studio.c1_native_pipeline_outputs(uuid,uuid,bigint,uuid,text)') AND prosrc IN ($oldbody$
DECLARE
    signing_key bytea;
    pipeline_scope jsonb;
    dataset_scope jsonb;
    connection_scope jsonb;
    existing jsonb;
    historical jsonb;
    denied CONSTANT jsonb := '{"success":false,"code":"PIPELINE_OUTPUT_ACCESS_DENIED"}';
BEGIN
    existing := ca_studio.c1_native_pipeline_worker_outputs(p_actor,p_output,p_epoch,p_nonce,p_signature);
    IF p_output IS NOT NULL AND existing->>'success'='true' THEN RETURN existing; END IF;
    IF p_output IS NULL AND existing->>'success' IS DISTINCT FROM 'true' THEN RETURN denied; END IF;
    IF current_database()<>'coreanalytics' OR session_user<>'coreanalytics_app'
        OR p_actor IS NULL OR p_epoch IS NULL OR p_nonce IS NULL
        OR abs(extract(epoch FROM clock_timestamp())-p_epoch)>30
        OR p_signature IS NULL OR p_signature !~ '^[a-f0-9]{64}$' THEN RETURN denied; END IF;
    SELECT secret INTO signing_key FROM ca_studio_preview.signing_secret WHERE singleton=1;
    IF signing_key IS NULL OR encode(public.hmac(convert_to('studio-pipeline-output-v1|'||p_actor||'|'||
        coalesce(p_output::text,'*')||'|'||p_epoch||'|'||p_nonce,'UTF8'),signing_key,'sha256'),'hex')<>p_signature THEN
        RETURN denied;
    END IF;
    pipeline_scope := ca_studio.c1_native_preview_read(p_actor,'PIPELINE',NULL,p_epoch,p_nonce,
        encode(public.hmac(convert_to(p_actor||'|PIPELINE|*|'||p_epoch||'|'||p_nonce,'UTF8'),signing_key,'sha256'),'hex'));
    dataset_scope := ca_studio.c1_native_preview_read(p_actor,'DATASET',NULL,p_epoch,p_nonce,
        encode(public.hmac(convert_to(p_actor||'|DATASET|*|'||p_epoch||'|'||p_nonce,'UTF8'),signing_key,'sha256'),'hex'));
    connection_scope := ca_studio.c1_native_preview_read(p_actor,'CONNECTION',NULL,p_epoch,p_nonce,
        encode(public.hmac(convert_to(p_actor||'|CONNECTION|*|'||p_epoch||'|'||p_nonce,'UTF8'),signing_key,'sha256'),'hex'));
    IF pipeline_scope->>'success' IS DISTINCT FROM 'true' OR dataset_scope->>'success' IS DISTINCT FROM 'true'
        OR connection_scope->>'success' IS DISTINCT FROM 'true' THEN RETURN denied; END IF;

    SELECT coalesce(jsonb_agg(jsonb_build_object(
        'output_version_id',artifact.output_id,'output_name',node->>'name',
        'output_node_id',artifact.ref->>'node_id','row_count',artifact.ref->'row_count',
        'schema_json',(artifact.ref->'schema')::text,'schema_digest',artifact.ref->>'schema_digest',
        'created_at',artifact.created_at,'run_id',artifact.run_id,'pipeline_id',artifact.pipeline_id,
        'pipeline_name',pipeline.object_name,'version',artifact.version,'private_output',false
    ) ORDER BY artifact.created_at DESC,artifact.output_id),'[]') INTO historical
    FROM ca_studio.beam_parquet_handoff_source artifact
    JOIN ca_studio.object_catalog pipeline ON pipeline.object_type='PIPELINE' AND pipeline.object_id=artifact.pipeline_id
    JOIN ca_studio.object_document producing ON producing.object_type='PIPELINE' AND producing.object_id=artifact.pipeline_id
        AND producing.version=CASE WHEN artifact.version=artifact.pipeline_source_version THEN artifact.version+1 ELSE artifact.version END
    CROSS JOIN LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(artifact.definition#>'{graph,outputs}')='array'
        THEN artifact.definition#>'{graph,outputs}' ELSE '[]'::jsonb END) node
    WHERE pipeline.object_status='NATIVE_DRAFT'
        AND (p_output IS NULL OR artifact.output_id=p_output)
        AND NOT EXISTS (SELECT 1 FROM ca_studio.pipeline_output live WHERE live.output_version_id=artifact.output_id)
        AND producing.document->>'source'='POSTGRES_NATIVE'
        AND producing.document->>'beam_source_version'=artifact.version::text
        AND producing.document->'definition'=artifact.definition
        AND node->>'id'=artifact.ref->>'node_id'
        AND length(node->>'name') BETWEEN 1 AND 150
        AND (pipeline_scope->'data') @> jsonb_build_array(jsonb_build_object('object_id',pipeline.object_id))
        AND NOT EXISTS (
            SELECT 1 FROM jsonb_array_elements_text(artifact.ref->'source_datasets') dependency(id)
            WHERE NOT EXISTS (
                SELECT 1 FROM ca_studio.object_catalog dataset
                JOIN ca_studio.dataset_source_binding binding ON binding.dataset_id=dataset.object_id
                    AND binding.source_document_version=dataset.current_version
                JOIN ca_studio.object_document document ON (document.object_type,document.object_id,document.version)
                    =(dataset.object_type,dataset.object_id,dataset.current_version)
                JOIN ca_studio.beam_verified_object proof ON proof.object_type='DATASET' AND proof.object_id=dataset.object_id
                WHERE dataset.object_type='DATASET' AND dataset.object_id::text=dependency.id
                    AND dataset.object_status='NATIVE_DIRECT_DATASET' AND binding.access_mode='DIRECT'
                    AND document.document->>'beam_source_version'=proof.catalog_version::text
                    AND proof.source_payload#>'{pdp,active}'='false'::jsonb
                    AND (dataset_scope->'data') @> jsonb_build_array(jsonb_build_object('object_id',dataset.object_id))
                    AND (connection_scope->'data') @> jsonb_build_array(jsonb_build_object('object_id',binding.connection_id))
                    AND NOT EXISTS (SELECT 1 FROM ca_studio.row_access_policy policy
                        WHERE policy.dataset_id=dataset.object_id AND policy.enabled)
            )
        );
    IF p_output IS NOT NULL AND jsonb_array_length(historical)<>1 THEN RETURN denied; END IF;
    RETURN jsonb_build_object('success',true,'data',coalesce(existing->'data','[]') || historical);
EXCEPTION WHEN data_exception THEN RETURN denied;
END
$oldbody$,$newbody$
DECLARE
    signing_key bytea;
    pipeline_scope jsonb;
    dataset_scope jsonb;
    connection_scope jsonb;
    existing jsonb;
    historical jsonb;
    denied CONSTANT jsonb := '{"success":false,"code":"PIPELINE_OUTPUT_ACCESS_DENIED"}';
BEGIN
    existing := ca_studio.c1_native_pipeline_worker_outputs(p_actor,p_output,p_epoch,p_nonce,p_signature);
    IF p_output IS NOT NULL AND existing->>'success'='true' THEN RETURN existing; END IF;
    IF p_output IS NULL AND existing->>'success' IS DISTINCT FROM 'true' THEN RETURN denied; END IF;
    IF current_database()<>'coreanalytics' OR session_user<>'coreanalytics_app'
        OR p_actor IS NULL OR p_epoch IS NULL OR p_nonce IS NULL
        OR abs(extract(epoch FROM clock_timestamp())-p_epoch)>30
        OR p_signature IS NULL OR p_signature !~ '^[a-f0-9]{64}$' THEN RETURN denied; END IF;
    SELECT secret INTO signing_key FROM ca_studio_preview.signing_secret WHERE singleton=1;
    IF signing_key IS NULL OR encode(public.hmac(convert_to('studio-pipeline-output-v1|'||p_actor||'|'||
        coalesce(p_output::text,'*')||'|'||p_epoch||'|'||p_nonce,'UTF8'),signing_key,'sha256'),'hex')<>p_signature THEN
        RETURN denied;
    END IF;
    pipeline_scope := ca_studio.c1_native_preview_read(p_actor,'PIPELINE',NULL,p_epoch,p_nonce,
        encode(public.hmac(convert_to(p_actor||'|PIPELINE|*|'||p_epoch||'|'||p_nonce,'UTF8'),signing_key,'sha256'),'hex'));
    dataset_scope := ca_studio.c1_native_preview_read(p_actor,'DATASET',NULL,p_epoch,p_nonce,
        encode(public.hmac(convert_to(p_actor||'|DATASET|*|'||p_epoch||'|'||p_nonce,'UTF8'),signing_key,'sha256'),'hex'));
    connection_scope := ca_studio.c1_native_preview_read(p_actor,'CONNECTION',NULL,p_epoch,p_nonce,
        encode(public.hmac(convert_to(p_actor||'|CONNECTION|*|'||p_epoch||'|'||p_nonce,'UTF8'),signing_key,'sha256'),'hex'));
    IF pipeline_scope->>'success' IS DISTINCT FROM 'true' OR dataset_scope->>'success' IS DISTINCT FROM 'true'
        OR connection_scope->>'success' IS DISTINCT FROM 'true' THEN RETURN denied; END IF;

    SELECT coalesce(jsonb_agg(jsonb_build_object(
        'output_version_id',artifact.output_id,'output_name',node->>'name',
        'output_node_id',artifact.ref->>'node_id','row_count',artifact.ref->'row_count',
        'schema_json',(artifact.ref->'schema')::text,'schema_digest',artifact.ref->>'schema_digest',
        'created_at',artifact.created_at,'run_id',artifact.run_id,'pipeline_id',artifact.pipeline_id,
        'pipeline_name',pipeline.object_name,'version',artifact.version,'private_output',false
    ) ORDER BY artifact.created_at DESC,artifact.output_id),'[]') INTO historical
    FROM ca_studio.beam_parquet_handoff_source artifact
    JOIN ca_studio.object_catalog pipeline ON pipeline.object_type='PIPELINE' AND pipeline.object_id=artifact.pipeline_id
    JOIN ca_studio.object_document producing ON producing.object_type='PIPELINE' AND producing.object_id=artifact.pipeline_id
        AND producing.version=CASE WHEN artifact.version=artifact.pipeline_source_version THEN artifact.version+1 ELSE artifact.version END
    CROSS JOIN LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(artifact.definition#>'{graph,outputs}')='array'
        THEN artifact.definition#>'{graph,outputs}' ELSE '[]'::jsonb END) node
    WHERE pipeline.object_status='NATIVE_DRAFT'
        AND (p_output IS NULL OR artifact.output_id=p_output)
        AND NOT EXISTS (SELECT 1 FROM ca_studio.pipeline_output live WHERE live.output_version_id=artifact.output_id)
        AND producing.document->>'source'='POSTGRES_NATIVE'
        AND producing.document->>'beam_source_version'=artifact.version::text
        AND producing.document->'definition'=artifact.definition
        AND node->>'id'=artifact.ref->>'node_id'
        AND length(node->>'name') BETWEEN 1 AND 150
        AND (pipeline_scope->'data') @> jsonb_build_array(jsonb_build_object('object_id',pipeline.object_id))
        AND NOT EXISTS (
            SELECT 1 FROM jsonb_array_elements_text(artifact.ref->'source_datasets') dependency(id)
            WHERE NOT EXISTS (
                SELECT 1 FROM ca_studio.object_catalog dataset
                JOIN ca_studio.dataset_source_binding binding ON binding.dataset_id=dataset.object_id
                    AND binding.source_document_version=dataset.current_version
                JOIN ca_studio.object_document document ON (document.object_type,document.object_id,document.version)
                    =(dataset.object_type,dataset.object_id,dataset.current_version)
                JOIN ca_studio.beam_verified_object proof ON proof.object_type='DATASET' AND proof.object_id=dataset.object_id
                WHERE dataset.object_type='DATASET' AND dataset.object_id::text=dependency.id
                    AND dataset.object_status='NATIVE_DIRECT_DATASET' AND binding.access_mode='DIRECT'
                    AND document.document->>'beam_source_version'=proof.catalog_version::text
                    AND proof.source_payload#>'{pdp,active}'='false'::jsonb
                    AND (dataset_scope->'data') @> jsonb_build_array(jsonb_build_object('object_id',dataset.object_id))
                    AND (connection_scope->'data') @> jsonb_build_array(jsonb_build_object('object_id',binding.connection_id))
                    AND NOT EXISTS (SELECT 1 FROM ca_studio.row_access_policy policy
                        WHERE policy.dataset_id=dataset.object_id AND policy.enabled)
            )
        );
    IF p_output IS NOT NULL AND jsonb_array_length(historical)<>1 THEN RETURN denied; END IF;
    RETURN jsonb_build_object('success',true,'data',(
        SELECT coalesce(jsonb_agg(row_item || jsonb_build_object('owner_name',
            (SELECT coalesce(nullif(u.display_name,''),u.username)
             FROM ca_studio.object_owner o JOIN ca_identity.user_account u ON u.user_id=o.owner_user_id
             WHERE o.object_type='PIPELINE' AND o.object_id::text=row_item->>'pipeline_id')) ORDER BY ord),'[]'::jsonb)
        FROM jsonb_array_elements(coalesce(existing->'data','[]') || historical) WITH ORDINALITY AS r(row_item,ord)
    ));
EXCEPTION WHEN data_exception THEN RETURN denied;
END
$newbody$)) THEN RAISE EXCEPTION 'SOURCE_CHANGED: c1_native_pipeline_outputs(uuid,uuid,bigint,uuid,text)'; END IF;
END
$guard$;
CREATE OR REPLACE FUNCTION ca_studio.c1_native_source_sharing(
    p_actor uuid,p_kind text,p_id uuid,p_epoch bigint,p_nonce uuid,p_payload text,p_signature text
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $sharing$
DECLARE
    signing_key bytea;
    context text;
    command jsonb;
    item jsonb;
    role text;
    owner_id uuid;
    owner_name text;
    manages boolean;
    principal_kind text;
    search_text text;
    denied CONSTANT jsonb := '{"success":false,"code":"NATIVE_DATASET_ACCESS_DENIED"}';
BEGIN
    IF current_database()<>'coreanalytics' OR session_user<>'coreanalytics_app'
       OR p_actor IS NULL OR p_kind NOT IN ('CONNECTION','DATASET') OR p_id IS NULL
       OR p_epoch IS NULL OR p_nonce IS NULL OR abs(extract(epoch FROM clock_timestamp())-p_epoch)>30
       OR p_payload IS NULL OR octet_length(p_payload)>1024
       OR p_signature IS NULL OR p_signature !~ '^[a-f0-9]{64}$' THEN RETURN denied; END IF;
    SELECT secret INTO signing_key FROM ca_studio_preview.signing_secret WHERE singleton=1;
    context := p_actor||'|'||p_kind||'|'||p_id||'|'||p_epoch||'|'||p_nonce;
    IF signing_key IS NULL OR encode(public.hmac(convert_to('studio-source-sharing-v1|'||context||'|'||
        p_payload,'UTF8'),signing_key,'sha256'),'hex')<>p_signature THEN RETURN denied; END IF;
    command := p_payload::jsonb;
    item := ca_studio.c1_native_preview_read(p_actor,p_kind,p_id,p_epoch,p_nonce,
        encode(public.hmac(convert_to(context,'UTF8'),signing_key,'sha256'),'hex'))#>'{data,0}';
    role := item->>'effective_role';
    IF role IS NULL OR (p_kind='DATASET' AND coalesce(item->>'object_status','') NOT IN ('NATIVE_DIRECT_DATASET','NATIVE_STORED_DATASET'))
        OR (p_kind='CONNECTION' AND NOT EXISTS (
            SELECT 1 FROM ca_studio.connection_metadata WHERE connection_id=p_id)) THEN RETURN denied; END IF;
    owner_id := (item->>'owner_user_id')::uuid;
    manages := role IN ('OWNER','ADMIN');
    IF command->>'action'='GET' THEN
        SELECT coalesce(nullif(display_name,''),username) INTO owner_name
            FROM ca_identity.user_account WHERE user_id=owner_id;
        RETURN jsonb_build_object('success',true,'data',jsonb_build_object(
            'owner_name',owner_name,'effective_role',role,'can_manage',manages,
            'shares',(SELECT coalesce(jsonb_agg(jsonb_build_object(
                'id',s.principal_id,'kind',s.principal_type,'access_role',s.access_role,
                'name',coalesce(nullif(u.display_name,''),u.username,g.group_name,s.principal_id::text))
                ORDER BY s.granted_at,s.principal_id),'[]'::jsonb)
                FROM ca_studio.object_share s
                LEFT JOIN ca_identity.user_account u ON s.principal_type='USER' AND u.user_id=s.principal_id
                LEFT JOIN ca_identity.user_group g ON s.principal_type='GROUP' AND g.group_id=s.principal_id
                WHERE manages AND s.object_type=p_kind AND s.object_id=p_id)));
    END IF;
    IF command->>'action' IS DISTINCT FROM 'DIRECTORY' OR NOT manages THEN RETURN denied; END IF;
    principal_kind := command->>'principal_type';
    search_text := lower(btrim(command->>'search'));
    IF coalesce(principal_kind,'') NOT IN ('USER','GROUP') OR
        coalesce(length(search_text),0) NOT BETWEEN 2 AND 100 THEN RETURN denied; END IF;
    RETURN jsonb_build_object('success',true,'data',(
        SELECT coalesce(jsonb_agg(jsonb_build_object('id',id,'kind',principal_kind,'name',name)
                          ORDER BY name,id),'[]'::jsonb)
        FROM (
            SELECT user_id AS id,concat_ws(' · ',nullif(display_name,username),username) AS name
            FROM ca_identity.user_account
            WHERE principal_kind='USER' AND user_id<>owner_id AND is_active AND NOT is_locked
                AND strpos(lower(concat_ws(' ',display_name,username)),search_text)>0
            UNION ALL
            SELECT group_id,group_name FROM ca_identity.user_group
            WHERE principal_kind='GROUP' AND is_active
                AND strpos(lower(concat_ws(' ',group_name,group_code)),search_text)>0
            ORDER BY name,id LIMIT 20
        ) recipients));
EXCEPTION WHEN data_exception THEN RETURN denied;
END
$sharing$;
CREATE OR REPLACE FUNCTION ca_studio.c1_native_stored_dataset(
    p_actor uuid,p_dataset uuid,p_epoch bigint,p_nonce uuid,p_payload text,p_signature text
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $stored$
DECLARE
    signing_key bytea;
    signing_context text;
    command jsonb;
    operation text;
    scope jsonb;
    selected_connection uuid;
    connection_version integer;
    dataset_name text;
    refresh_request uuid;
    source_context jsonb;
    snapshot jsonb;
    job ca_studio.job_run%ROWTYPE;
    denied CONSTANT jsonb := '{"success":false,"code":"NATIVE_DATASET_ACCESS_DENIED"}';
BEGIN
    IF current_database()<>'coreanalytics' OR session_user<>'coreanalytics_app'
       OR p_actor IS NULL OR p_epoch IS NULL OR p_nonce IS NULL
       OR abs(extract(epoch FROM clock_timestamp())-p_epoch)>30
       OR p_payload IS NULL OR octet_length(p_payload)>16000
       OR p_signature IS NULL OR p_signature !~ '^[a-f0-9]{64}$' THEN RETURN denied; END IF;
    SELECT secret INTO signing_key FROM ca_studio_preview.signing_secret WHERE singleton=1;
    signing_context := p_actor||'|DATASET|'||coalesce(p_dataset::text,'*')||'|'||p_epoch||'|'||p_nonce;
    IF signing_key IS NULL OR encode(public.hmac(
        convert_to('studio-native-stored-v1|'||signing_context||'|'||p_payload,'UTF8'),
        signing_key,'sha256'),'hex')<>p_signature THEN RETURN denied; END IF;
    command := p_payload::jsonb;
    operation := command->>'action';
    IF operation IS NULL OR operation NOT IN ('LIST','CREATE','REFRESH','SNAPSHOT')
       OR ((operation='LIST') IS DISTINCT FROM (p_dataset IS NULL)) THEN RETURN denied; END IF;

    IF operation='LIST' THEN
        scope := ca_studio.c1_native_preview_read(p_actor,'DATASET',NULL,p_epoch,p_nonce,
            encode(public.hmac(convert_to(signing_context,'UTF8'),signing_key,'sha256'),'hex'));
        IF scope->>'success' IS DISTINCT FROM 'true' THEN RETURN denied; END IF;
        RETURN jsonb_build_object('success',true,'data',(
            SELECT coalesce(jsonb_agg(jsonb_build_object(
                'dataset_id',c.object_id,'dataset_name',c.object_name,'effective_role',visible->>'effective_role',
                'owner_name',(SELECT coalesce(nullif(u.display_name,''),u.username) FROM ca_identity.user_account u WHERE u.user_id=(visible->>'owner_user_id')::uuid),
                'description',coalesce(d.document->>'description',''),
                'created_at',c.created_at,'connection_id',b.connection_id,'connection_name',conn.object_name,
                'connector_type',m.connector_type,'source_schema',b.source_schema,'source_name',b.source_name,
                'source_type',b.source_type,'access_mode','STORED','origin_type','NATIVE_STORED',
                'storage_status',CASE WHEN published.snapshot IS NULL THEN 'NOT_READY' ELSE 'READY' END,
                'row_count',published.snapshot->'row_count','last_ingested_at',published.snapshot->'finished_at',
                'refresh_status',last_job.run_status,'refresh_error',last_job.error_code
            ) ORDER BY c.created_at DESC,c.object_id),'[]'::jsonb)
            FROM jsonb_array_elements(scope->'data') visible
            JOIN ca_studio.object_catalog c ON c.object_type='DATASET' AND c.object_id=(visible->>'object_id')::uuid
            JOIN ca_studio.object_document d ON (d.object_type,d.object_id,d.version)=(c.object_type,c.object_id,c.current_version)
            JOIN ca_studio.dataset_source_binding b ON b.dataset_id=c.object_id AND b.source_document_version=d.version
            JOIN ca_studio.object_catalog conn ON conn.object_type='CONNECTION' AND conn.object_id=b.connection_id
            JOIN ca_studio.connection_metadata m ON m.connection_id=b.connection_id
            LEFT JOIN LATERAL (
                SELECT ca_studio.c1_native_stored_snapshot(c.object_id) AS snapshot
                WHERE ca_studio.c1_pipeline_input_context(p_actor,c.object_id,true) IS NOT NULL
                OFFSET 0
            ) published ON true
            LEFT JOIN LATERAL (
                SELECT j.run_status,j.error_code FROM ca_studio.job_run j
                WHERE j.object_type='DATASET' AND j.object_id=c.object_id
                ORDER BY j.submitted_at DESC,j.run_id DESC LIMIT 1
            ) last_job ON true
            WHERE c.object_status='NATIVE_STORED_DATASET' AND visible->>'effective_role' IN ('OWNER','ADMIN')
        ));
    END IF;

    IF operation='CREATE' THEN
        selected_connection := (command->>'connection_id')::uuid;
        connection_version := (command->>'connection_version')::integer;
        dataset_name := btrim(command->>'dataset_name');
        IF selected_connection IS NULL OR coalesce(connection_version,0)<1
           OR coalesce(length(dataset_name),0) NOT BETWEEN 1 AND 150
           OR length(command->>'description')>1000
           OR coalesce(command->>'source_type','') NOT IN ('BASE TABLE','VIEW')
           OR coalesce(length(btrim(command->>'source_schema')),0) NOT BETWEEN 1 AND 255
           OR coalesce(length(btrim(command->>'source_name')),0) NOT BETWEEN 1 AND 255 THEN
            RETURN '{"success":false,"code":"DATASET_SOURCE_INVALID"}';
        END IF;
        PERFORM 1 FROM ca_studio.object_owner WHERE object_type='CONNECTION' AND object_id=selected_connection FOR SHARE;
        signing_context := p_actor||'|CONNECTION|'||selected_connection||'|'||p_epoch||'|'||p_nonce;
        scope := ca_studio.c1_native_connection_runtime(p_actor,selected_connection,p_epoch,p_nonce,'CHECK_SOURCE',connection_version,
            encode(public.hmac(convert_to('studio-runtime-v1|'||signing_context||'|CHECK_SOURCE|'||connection_version,
                'UTF8'),signing_key,'sha256'),'hex'));
        IF scope->>'success' IS DISTINCT FROM 'true' THEN RETURN scope; END IF;
        IF NOT EXISTS (SELECT 1 FROM ca_studio.connection_metadata m WHERE m.connection_id=selected_connection
                       AND m.connector_type IN ('postgresql','sqlserver')) THEN RETURN denied; END IF;
        PERFORM pg_advisory_xact_lock(44111,hashtext(lower(dataset_name)));
        IF EXISTS (SELECT 1 FROM ca_studio.object_catalog WHERE object_type='DATASET'
            AND object_status='NATIVE_STORED_DATASET' AND lower(object_name)=lower(dataset_name)) THEN
            RETURN '{"success":false,"code":"NATIVE_DATASET_DUPLICATE"}';
        END IF;
    ELSE
        IF operation='REFRESH' THEN
            PERFORM 1 FROM ca_studio.object_owner WHERE object_type='DATASET' AND object_id=p_dataset FOR UPDATE;
        END IF;
        source_context := ca_studio.c1_pipeline_input_context(p_actor,p_dataset,true);
        IF source_context IS NULL THEN RETURN denied; END IF;
        IF operation='SNAPSHOT' THEN
            snapshot := ca_studio.c1_native_stored_snapshot(p_dataset);
            IF snapshot IS NULL THEN RETURN '{"success":false,"code":"STORED_SNAPSHOT_NOT_READY"}'; END IF;
            RETURN jsonb_build_object('success',true,'data',snapshot);
        END IF;
        refresh_request := (command->>'request_id')::uuid;
        IF refresh_request IS NULL THEN RETURN denied; END IF;
        PERFORM pg_advisory_xact_lock(hashtext(p_actor::text),hashtext(refresh_request::text));
        SELECT j.* INTO job FROM ca_studio.job_run j WHERE j.requested_by=p_actor AND j.request_id=refresh_request;
        IF FOUND THEN
            IF job.object_type<>'DATASET' OR job.object_id<>p_dataset THEN
                RETURN '{"success":false,"code":"DATASET_REFRESH_REQUEST_CONFLICT"}';
            END IF;
        ELSE
            SELECT j.* INTO job FROM ca_studio.job_run j
            WHERE j.object_type='DATASET' AND j.object_id=p_dataset AND j.pipeline_version IS NOT NULL
              AND j.run_status IN ('QUEUED','RUNNING');
        END IF;
        IF job.run_id IS NOT NULL THEN
            RETURN jsonb_build_object('success',true,'data',jsonb_build_object('run_id',job.run_id,'run_status',job.run_status));
        END IF;
    END IF;

    IF abs(extract(epoch FROM clock_timestamp())-p_epoch)>30 THEN RETURN denied; END IF;
    INSERT INTO ca_studio.access_request_nonce VALUES(p_nonce,to_timestamp(p_epoch+31)) ON CONFLICT DO NOTHING;
    IF NOT FOUND THEN RETURN denied; END IF;
    DELETE FROM ca_studio.access_request_nonce WHERE nonce IN (
        SELECT nonce FROM ca_studio.access_request_nonce WHERE expires_at<clock_timestamp()
        ORDER BY expires_at LIMIT 100 FOR UPDATE SKIP LOCKED
    );

    IF operation='CREATE' THEN
        INSERT INTO ca_studio.object_catalog(object_type,object_id,object_name,object_status,created_by)
        VALUES('DATASET',p_dataset,dataset_name,'NATIVE_STORED_DATASET',p_actor);
        INSERT INTO ca_studio.object_owner(object_type,object_id,owner_user_id) VALUES('DATASET',p_dataset,p_actor);
        INSERT INTO ca_studio.object_document(object_type,object_id,version,document,created_by)
        VALUES('DATASET',p_dataset,1,jsonb_build_object(
            'source','POSTGRES_NATIVE','definition_state','NATIVE_STORED_INGEST','source_version',1,
            'description',coalesce(command->>'description',''),'definition',jsonb_build_object(
                'nodes','[
                    {"id":"input","type":"pipeline","position":{"x":0,"y":0},"data":{"label":"Input Dataset"}},
                    {"id":"output","type":"pipeline","position":{"x":300,"y":0},"data":{"label":"Output Dataset"}}
                ]'::jsonb,'edges','[{"id":"edge","source":"input","target":"output"}]'::jsonb,'graph',jsonb_build_object(
                    'sources',jsonb_build_array(jsonb_build_object('id','input','kind','dataset','dataset_id',p_dataset)),
                    'nodes','[]'::jsonb,'outputs',jsonb_build_array(jsonb_build_object(
                        'id','output','name',dataset_name,'input','{"node":"input","port":"main"}'::jsonb))))),p_actor);
        INSERT INTO ca_studio.dataset_source_binding(dataset_id,source_document_version,connection_id,
            access_mode,source_kind,source_schema,source_name,source_type)
        VALUES(p_dataset,1,selected_connection,'STORED','RELATION',command->>'source_schema',
            command->>'source_name',command->>'source_type');
        INSERT INTO ca_studio.change_audit(actor_user_id,action,object_type,object_id,result_code)
        VALUES(p_actor,'NATIVE_STORED_CREATE','DATASET',p_dataset,'OK');
        RETURN jsonb_build_object('success',true,'data',jsonb_build_object('dataset_id',p_dataset));
    END IF;

    INSERT INTO ca_studio.job_run(run_id,object_type,object_id,requested_by,run_status,request_id,pipeline_version)
    VALUES(gen_random_uuid(),'DATASET',p_dataset,p_actor,'QUEUED',refresh_request,(source_context->>'dataset_version')::integer)
    RETURNING * INTO job;
    RETURN jsonb_build_object('success',true,'data',jsonb_build_object('run_id',job.run_id,'run_status',job.run_status));
EXCEPTION WHEN data_exception THEN RETURN denied;
END
$stored$;
CREATE OR REPLACE FUNCTION ca_studio.c1_native_pipeline_outputs(
    p_actor uuid,p_output uuid,p_epoch bigint,p_nonce uuid,p_signature text
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $outputs$
DECLARE
    signing_key bytea;
    pipeline_scope jsonb;
    dataset_scope jsonb;
    connection_scope jsonb;
    existing jsonb;
    historical jsonb;
    denied CONSTANT jsonb := '{"success":false,"code":"PIPELINE_OUTPUT_ACCESS_DENIED"}';
BEGIN
    existing := ca_studio.c1_native_pipeline_worker_outputs(p_actor,p_output,p_epoch,p_nonce,p_signature);
    IF p_output IS NOT NULL AND existing->>'success'='true' THEN RETURN existing; END IF;
    IF p_output IS NULL AND existing->>'success' IS DISTINCT FROM 'true' THEN RETURN denied; END IF;
    IF current_database()<>'coreanalytics' OR session_user<>'coreanalytics_app'
        OR p_actor IS NULL OR p_epoch IS NULL OR p_nonce IS NULL
        OR abs(extract(epoch FROM clock_timestamp())-p_epoch)>30
        OR p_signature IS NULL OR p_signature !~ '^[a-f0-9]{64}$' THEN RETURN denied; END IF;
    SELECT secret INTO signing_key FROM ca_studio_preview.signing_secret WHERE singleton=1;
    IF signing_key IS NULL OR encode(public.hmac(convert_to('studio-pipeline-output-v1|'||p_actor||'|'||
        coalesce(p_output::text,'*')||'|'||p_epoch||'|'||p_nonce,'UTF8'),signing_key,'sha256'),'hex')<>p_signature THEN
        RETURN denied;
    END IF;
    pipeline_scope := ca_studio.c1_native_preview_read(p_actor,'PIPELINE',NULL,p_epoch,p_nonce,
        encode(public.hmac(convert_to(p_actor||'|PIPELINE|*|'||p_epoch||'|'||p_nonce,'UTF8'),signing_key,'sha256'),'hex'));
    dataset_scope := ca_studio.c1_native_preview_read(p_actor,'DATASET',NULL,p_epoch,p_nonce,
        encode(public.hmac(convert_to(p_actor||'|DATASET|*|'||p_epoch||'|'||p_nonce,'UTF8'),signing_key,'sha256'),'hex'));
    connection_scope := ca_studio.c1_native_preview_read(p_actor,'CONNECTION',NULL,p_epoch,p_nonce,
        encode(public.hmac(convert_to(p_actor||'|CONNECTION|*|'||p_epoch||'|'||p_nonce,'UTF8'),signing_key,'sha256'),'hex'));
    IF pipeline_scope->>'success' IS DISTINCT FROM 'true' OR dataset_scope->>'success' IS DISTINCT FROM 'true'
        OR connection_scope->>'success' IS DISTINCT FROM 'true' THEN RETURN denied; END IF;

    SELECT coalesce(jsonb_agg(jsonb_build_object(
        'output_version_id',artifact.output_id,'output_name',node->>'name',
        'output_node_id',artifact.ref->>'node_id','row_count',artifact.ref->'row_count',
        'schema_json',(artifact.ref->'schema')::text,'schema_digest',artifact.ref->>'schema_digest',
        'created_at',artifact.created_at,'run_id',artifact.run_id,'pipeline_id',artifact.pipeline_id,
        'pipeline_name',pipeline.object_name,'version',artifact.version,'private_output',false
    ) ORDER BY artifact.created_at DESC,artifact.output_id),'[]') INTO historical
    FROM ca_studio.beam_parquet_handoff_source artifact
    JOIN ca_studio.object_catalog pipeline ON pipeline.object_type='PIPELINE' AND pipeline.object_id=artifact.pipeline_id
    JOIN ca_studio.object_document producing ON producing.object_type='PIPELINE' AND producing.object_id=artifact.pipeline_id
        AND producing.version=CASE WHEN artifact.version=artifact.pipeline_source_version THEN artifact.version+1 ELSE artifact.version END
    CROSS JOIN LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(artifact.definition#>'{graph,outputs}')='array'
        THEN artifact.definition#>'{graph,outputs}' ELSE '[]'::jsonb END) node
    WHERE pipeline.object_status='NATIVE_DRAFT'
        AND (p_output IS NULL OR artifact.output_id=p_output)
        AND NOT EXISTS (SELECT 1 FROM ca_studio.pipeline_output live WHERE live.output_version_id=artifact.output_id)
        AND producing.document->>'source'='POSTGRES_NATIVE'
        AND producing.document->>'beam_source_version'=artifact.version::text
        AND producing.document->'definition'=artifact.definition
        AND node->>'id'=artifact.ref->>'node_id'
        AND length(node->>'name') BETWEEN 1 AND 150
        AND (pipeline_scope->'data') @> jsonb_build_array(jsonb_build_object('object_id',pipeline.object_id))
        AND NOT EXISTS (
            SELECT 1 FROM jsonb_array_elements_text(artifact.ref->'source_datasets') dependency(id)
            WHERE NOT EXISTS (
                SELECT 1 FROM ca_studio.object_catalog dataset
                JOIN ca_studio.dataset_source_binding binding ON binding.dataset_id=dataset.object_id
                    AND binding.source_document_version=dataset.current_version
                JOIN ca_studio.object_document document ON (document.object_type,document.object_id,document.version)
                    =(dataset.object_type,dataset.object_id,dataset.current_version)
                JOIN ca_studio.beam_verified_object proof ON proof.object_type='DATASET' AND proof.object_id=dataset.object_id
                WHERE dataset.object_type='DATASET' AND dataset.object_id::text=dependency.id
                    AND dataset.object_status='NATIVE_DIRECT_DATASET' AND binding.access_mode='DIRECT'
                    AND document.document->>'beam_source_version'=proof.catalog_version::text
                    AND proof.source_payload#>'{pdp,active}'='false'::jsonb
                    AND (dataset_scope->'data') @> jsonb_build_array(jsonb_build_object('object_id',dataset.object_id))
                    AND (connection_scope->'data') @> jsonb_build_array(jsonb_build_object('object_id',binding.connection_id))
                    AND NOT EXISTS (SELECT 1 FROM ca_studio.row_access_policy policy
                        WHERE policy.dataset_id=dataset.object_id AND policy.enabled)
            )
        );
    IF p_output IS NOT NULL AND jsonb_array_length(historical)<>1 THEN RETURN denied; END IF;
    RETURN jsonb_build_object('success',true,'data',(
        SELECT coalesce(jsonb_agg(row_item || jsonb_build_object('owner_name',
            (SELECT coalesce(nullif(u.display_name,''),u.username)
             FROM ca_studio.object_owner o JOIN ca_identity.user_account u ON u.user_id=o.owner_user_id
             WHERE o.object_type='PIPELINE' AND o.object_id::text=row_item->>'pipeline_id')) ORDER BY ord),'[]'::jsonb)
        FROM jsonb_array_elements(coalesce(existing->'data','[]') || historical) WITH ORDINALITY AS r(row_item,ord)
    ));
EXCEPTION WHEN data_exception THEN RETURN denied;
END
$outputs$;
-- Backfill only genuinely absent STORED ownership, preserving existing owner and ACL.
DO $backfill$
DECLARE v_owner uuid; v_count integer;
BEGIN
 IF EXISTS (SELECT 1 FROM ca_studio.object_catalog c WHERE c.object_type='DATASET' AND c.object_status='NATIVE_STORED_DATASET' AND NOT EXISTS (SELECT 1 FROM ca_studio.object_owner o WHERE (o.object_type,o.object_id)=(c.object_type,c.object_id))) THEN
   SELECT count(*) INTO v_count FROM ca_identity.user_account WHERE lower(username)='ronald' AND is_active AND NOT is_locked;
   IF v_count<>1 THEN RAISE EXCEPTION 'RONALD_ACCOUNT_NOT_FOUND_OR_AMBIGUOUS'; END IF;
   SELECT user_id INTO v_owner FROM ca_identity.user_account WHERE lower(username)='ronald' AND is_active AND NOT is_locked;
   INSERT INTO ca_studio.object_owner(object_type,object_id,owner_user_id)
   SELECT c.object_type,c.object_id,v_owner FROM ca_studio.object_catalog c WHERE c.object_type='DATASET' AND c.object_status='NATIVE_STORED_DATASET' AND NOT EXISTS (SELECT 1 FROM ca_studio.object_owner o WHERE (o.object_type,o.object_id)=(c.object_type,c.object_id))
   ON CONFLICT (object_type,object_id) DO NOTHING;
 END IF;
END
$backfill$;
COMMIT;
