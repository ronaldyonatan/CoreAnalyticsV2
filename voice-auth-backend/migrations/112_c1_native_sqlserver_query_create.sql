-- Native SQL Server query definitions. This migration does not enable query
-- execution: the worker guard and query-source authorization remain closed.
-- Apply only after the complete local ingestion path has been reviewed.
CREATE OR REPLACE FUNCTION ca_studio.c1_native_sqlserver_query_create(
    p_actor uuid, p_dataset uuid, p_epoch bigint, p_nonce uuid, p_payload text, p_signature text
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $query$
DECLARE
    signing_key bytea;
    signing_context text;
    command jsonb;
    selected_connection uuid;
    connection_version integer;
    dataset_name text;
    query_text text;
    query_digest text;
    scope jsonb;
    denied CONSTANT jsonb := '{"success":false,"code":"NATIVE_DATASET_ACCESS_DENIED"}';
BEGIN
    IF current_database() <> 'coreanalytics' OR session_user <> 'coreanalytics_app'
        OR p_actor IS NULL OR p_dataset IS NULL OR p_epoch IS NULL OR p_nonce IS NULL
        OR abs(extract(epoch FROM clock_timestamp()) - p_epoch) > 30
        OR p_payload IS NULL OR octet_length(p_payload) > 65536
        OR p_signature IS NULL OR p_signature !~ '^[a-f0-9]{64}$' THEN RETURN denied; END IF;
    SELECT secret INTO signing_key FROM ca_studio_preview.signing_secret WHERE singleton=1;
    signing_context := p_actor||'|DATASET|'||p_dataset||'|'||p_epoch||'|'||p_nonce;
    IF signing_key IS NULL OR encode(public.hmac(convert_to(
        'studio-native-query-create-v1|'||signing_context||'|'||p_payload, 'UTF8'),
        signing_key, 'sha256'), 'hex') <> p_signature THEN RETURN denied; END IF;
    command := p_payload::jsonb;
    IF jsonb_typeof(command) <> 'object' OR (SELECT count(*) FROM jsonb_object_keys(command)) <> 5
        OR NOT command ?& ARRAY['connection_id','connection_version','dataset_name','description','query']
        OR jsonb_typeof(command->'connection_id') <> 'string'
        OR jsonb_typeof(command->'connection_version') <> 'number'
        OR jsonb_typeof(command->'dataset_name') <> 'string'
        OR jsonb_typeof(command->'description') <> 'string'
        OR jsonb_typeof(command->'query') <> 'string' THEN RETURN denied; END IF;
    selected_connection := (command->>'connection_id')::uuid;
    connection_version := (command->>'connection_version')::integer;
    dataset_name := btrim(command->>'dataset_name');
    query_text := command->>'query';
    IF connection_version < 1 OR length(dataset_name) NOT BETWEEN 1 AND 150
        OR length(command->>'description') > 1000 OR length(btrim(query_text)) NOT BETWEEN 1 AND 32000
        OR octet_length(query_text) > 64000 THEN RETURN denied; END IF;
    PERFORM 1 FROM ca_studio.object_owner WHERE object_type='CONNECTION' AND object_id=selected_connection FOR SHARE;
    signing_context := p_actor||'|CONNECTION|'||selected_connection||'|'||p_epoch||'|'||p_nonce;
    scope := ca_studio.c1_native_connection_runtime(p_actor, selected_connection, p_epoch, p_nonce,
        'CHECK_SOURCE', connection_version, encode(public.hmac(convert_to(
        'studio-runtime-v1|'||signing_context||'|CHECK_SOURCE|'||connection_version, 'UTF8'),
        signing_key, 'sha256'), 'hex'));
    IF scope->>'success' IS DISTINCT FROM 'true' THEN RETURN denied; END IF;
    IF NOT EXISTS (SELECT 1 FROM ca_studio.connection_metadata m WHERE m.connection_id=selected_connection
                   AND m.connector_type='sqlserver' AND m.is_active AND m.credential_state='READY') THEN RETURN denied; END IF;
    PERFORM pg_advisory_xact_lock(44111, hashtext(lower(dataset_name)));
    IF EXISTS (SELECT 1 FROM ca_studio.object_catalog WHERE object_type='DATASET'
        AND object_status='NATIVE_STORED_DATASET' AND lower(object_name)=lower(dataset_name)) THEN
        RETURN '{"success":false,"code":"NATIVE_DATASET_DUPLICATE"}';
    END IF;
    IF abs(extract(epoch FROM clock_timestamp()) - p_epoch) > 30 THEN RETURN denied; END IF;
    INSERT INTO ca_studio.access_request_nonce VALUES(p_nonce,to_timestamp(p_epoch+31)) ON CONFLICT DO NOTHING;
    IF NOT FOUND THEN RETURN denied; END IF;
    query_digest := encode(public.digest(convert_to(query_text,'UTF8'),'sha256'),'hex');
    INSERT INTO ca_studio.object_catalog(object_type,object_id,object_name,object_status,created_by)
    VALUES('DATASET',p_dataset,dataset_name,'NATIVE_STORED_DATASET',p_actor);
    INSERT INTO ca_studio.object_owner(object_type,object_id,owner_user_id) VALUES('DATASET',p_dataset,p_actor);
    INSERT INTO ca_studio.object_document(object_type,object_id,version,document,created_by)
    VALUES('DATASET',p_dataset,1,jsonb_build_object(
        'source','POSTGRES_NATIVE','definition_state','NATIVE_STORED_INGEST','source_version',1,
        'description',command->>'description','query_text_digest',query_digest,
        'native_sqlserver_query',true,'definition',jsonb_build_object(
            'nodes','[{"id":"input","type":"pipeline","position":{"x":0,"y":0},"data":{"label":"Input Dataset"}},{"id":"output","type":"pipeline","position":{"x":300,"y":0},"data":{"label":"Output Dataset"}}]'::jsonb,
            'edges','[{"id":"edge","source":"input","target":"output"}]'::jsonb,
            'graph',jsonb_build_object('sources',jsonb_build_array(jsonb_build_object('id','input','kind','dataset','dataset_id',p_dataset)),
                'nodes','[]'::jsonb,'outputs',jsonb_build_array(jsonb_build_object('id','output','name',dataset_name,
                    'input','{"node":"input","port":"main"}'::jsonb))))),p_actor);
    INSERT INTO ca_studio.dataset_source_binding(dataset_id,source_document_version,connection_id,access_mode,source_kind)
    VALUES(p_dataset,1,selected_connection,'STORED','QUERY');
    INSERT INTO ca_studio.dataset_query_definition(dataset_id,dialect,query_text)
    VALUES(p_dataset,'sqlserver',query_text);
    INSERT INTO ca_studio.change_audit(actor_user_id,action,object_type,object_id,result_code)
    VALUES(p_actor,'NATIVE_SQL_QUERY_CREATE','DATASET',p_dataset,'OK');
    RETURN jsonb_build_object('success',true,'data',jsonb_build_object('dataset_id',p_dataset));
EXCEPTION WHEN data_exception THEN RETURN denied;
END
$query$;
REVOKE ALL ON FUNCTION ca_studio.c1_native_sqlserver_query_create(uuid,uuid,bigint,uuid,text,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION ca_studio.c1_native_sqlserver_query_create(uuid,uuid,bigint,uuid,text,text) TO coreanalytics_app;
