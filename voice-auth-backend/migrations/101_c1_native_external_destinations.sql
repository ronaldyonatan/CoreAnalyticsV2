-- Stage 3-5: native external destination execution, local trial only.
BEGIN;
SET LOCAL lock_timeout='5s';
SET LOCAL statement_timeout='60s';
DO $preflight$ BEGIN
 IF current_database()<>'coreanalytics' OR session_user<>'postgres' THEN RAISE EXCEPTION 'Local coreanalytics administrator required'; END IF;
END $preflight$;

CREATE TABLE ca_studio.pipeline_destination_snapshot (
 run_id uuid PRIMARY KEY REFERENCES ca_studio.job_run(run_id),
 lease_generation bigint NOT NULL,
 connection_id uuid NOT NULL,
 authorization_token text NOT NULL CHECK (authorization_token ~ '^[0-9a-f]{64}$')
);
REVOKE ALL ON ca_studio.pipeline_destination_snapshot FROM PUBLIC,coreanalytics_app,coreanalytics_pipeline_worker;

-- Only owner/admin of an active native connection. No access through shares or source dataset ACLs.
-- This internal helper returns an encrypted envelope, not plaintext credentials.
CREATE FUNCTION ca_studio.c1_pipeline_destination_context(p_actor uuid,p_graph jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $ctx$
DECLARE d jsonb; s jsonb; source_context jsonb; result jsonb; cid uuid;
BEGIN
 IF jsonb_typeof(p_graph->'outputs') IS DISTINCT FROM 'array' OR jsonb_array_length(p_graph->'outputs')<>1 THEN RETURN NULL; END IF;
 d:=p_graph#>'{outputs,0,destination}';
 IF jsonb_typeof(d) IS DISTINCT FROM 'object' OR d->>'kind' NOT IN ('typesense','sqlserver','postgresql','azure_sql','mysql','mariadb') THEN RETURN NULL; END IF;
 IF (d->>'kind'='typesense' AND coalesce(d->>'mode','') NOT IN ('create','upsert')) OR
    (d->>'kind'<>'typesense' AND coalesce(d->>'mode','') NOT IN ('append','upsert')) THEN RETURN NULL; END IF;
 cid:=(d->>'connection_id')::uuid;
 IF cid IS NULL OR jsonb_typeof(p_graph->'sources') IS DISTINCT FROM 'array' THEN RETURN NULL; END IF;
 -- External systems cannot inherit the native row-level policy. Deny protected inputs.
 FOR s IN SELECT value FROM jsonb_array_elements(p_graph->'sources') LOOP
   IF s->>'kind'='fixed' THEN CONTINUE; END IF;
   IF s->>'kind' IS DISTINCT FROM 'dataset' THEN RETURN NULL; END IF;
   source_context:=ca_studio.c1_pipeline_input_context(p_actor,(s->>'dataset_id')::uuid,false);
   IF source_context IS NULL OR source_context->>'row_policy_enabled' IS DISTINCT FROM 'false' THEN RETURN NULL; END IF;
 END LOOP;
 SELECT jsonb_build_object('success',true,'connection_id',m.connection_id,'version',c.current_version,
   'target',jsonb_build_object('connector_type',m.connector_type,'server_host',m.server_host,'server_port',m.server_port,
       'database_name',m.database_name,'login_username',m.login_username,'encrypt_transport',m.encrypt_transport,
       'trust_server_certificate',m.trust_server_certificate,'connection_timeout_seconds',m.connection_timeout_seconds),
   'nonce_hex',encode(v.nonce,'hex'),'ciphertext_hex',encode(v.ciphertext,'hex'),
   'owner_user_id',own.owner_user_id) INTO result
 FROM ca_studio.connection_metadata m
 JOIN ca_studio.connection_vault v ON v.connection_id=m.connection_id AND v.key_version=2
 JOIN ca_studio.object_catalog c ON c.object_type='CONNECTION' AND c.object_id=m.connection_id
 JOIN ca_studio.object_owner own ON own.object_type='CONNECTION' AND own.object_id=m.connection_id
 JOIN ca_identity.user_account u ON u.user_id=p_actor AND u.is_active AND NOT u.is_locked
 WHERE m.connection_id=cid AND m.connector_type=d->>'kind' AND m.is_active AND m.credential_state='READY'
 AND (own.owner_user_id=p_actor OR EXISTS (SELECT 1 FROM ca_identity.user_group_member gm
       JOIN ca_identity.user_group g ON g.group_id=gm.group_id AND g.is_active
       JOIN ca_studio.object_admin_group ag ON ag.group_id=g.group_id WHERE gm.user_id=p_actor))
 AND EXISTS (SELECT 1 FROM ca_identity.user_group_member gm JOIN ca_identity.user_group g ON g.group_id=gm.group_id AND g.is_active
       JOIN ca_identity.group_menu_access ma ON ma.group_id=g.group_id AND ma.can_view
       JOIN ca_identity.menu mn ON mn.menu_id=ma.menu_id AND mn.is_active WHERE gm.user_id=p_actor AND mn.menu_code='DATA_STUDIO');
 RETURN result;
EXCEPTION WHEN data_exception THEN RETURN NULL;
END $ctx$;
REVOKE ALL ON FUNCTION ca_studio.c1_pipeline_destination_context(uuid,jsonb) FROM PUBLIC,coreanalytics_app,coreanalytics_pipeline_worker;

CREATE FUNCTION ca_studio.c1_pipeline_destinations_ready(p_actor uuid,p_graph jsonb)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $ready$
BEGIN
 IF jsonb_typeof(p_graph->'outputs') IS DISTINCT FROM 'array' THEN RETURN false; END IF;
 IF NOT EXISTS(SELECT 1 FROM jsonb_array_elements(p_graph->'outputs') o WHERE o ? 'destination') THEN RETURN true; END IF;
 RETURN ca_studio.c1_pipeline_destination_context(p_actor,p_graph) IS NOT NULL;
END $ready$;
REVOKE ALL ON FUNCTION ca_studio.c1_pipeline_destinations_ready(uuid,jsonb) FROM PUBLIC,coreanalytics_app,coreanalytics_pipeline_worker;

CREATE FUNCTION ca_studio.c1_pipeline_destination_target(p_run uuid,p_worker uuid,p_generation bigint,p_connection uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $target$
DECLARE actor uuid; graph jsonb; ctx jsonb; token text;
 denied CONSTANT jsonb:='{"success":false,"code":"DESTINATION_CONNECTION_DENIED"}';
BEGIN
 IF NOT ca_studio.c1_pipeline_execution_authorize(p_run,p_worker,p_generation) THEN RETURN denied; END IF;
 SELECT j.requested_by,d.document#>'{definition,graph}' INTO actor,graph FROM ca_studio.job_run j
 JOIN ca_studio.object_document d ON (d.object_type,d.object_id,d.version)=(j.object_type,j.object_id,j.pipeline_version)
 WHERE j.run_id=p_run AND j.object_type='PIPELINE' AND j.run_status='RUNNING' AND j.worker_id=p_worker
   AND j.lease_generation=p_generation AND j.lease_expires_at>clock_timestamp() AND NOT j.cancel_requested FOR SHARE OF j;
 IF NOT FOUND OR (graph#>>'{outputs,0,destination,connection_id}')::uuid IS DISTINCT FROM p_connection THEN RETURN denied; END IF;
 ctx:=ca_studio.c1_pipeline_destination_context(actor,graph);
 IF ctx IS NULL THEN RETURN denied; END IF;
 token:=encode(public.digest(convert_to(ctx::text,'UTF8'),'sha256'),'hex');
 INSERT INTO ca_studio.pipeline_destination_snapshot VALUES(p_run,p_generation,p_connection,token) ON CONFLICT DO NOTHING;
 IF NOT EXISTS(SELECT 1 FROM ca_studio.pipeline_destination_snapshot WHERE run_id=p_run AND lease_generation=p_generation AND connection_id=p_connection AND authorization_token=token) THEN RETURN denied; END IF;
 RETURN ctx - 'owner_user_id';
EXCEPTION WHEN data_exception THEN RETURN denied;
END $target$;
REVOKE ALL ON FUNCTION ca_studio.c1_pipeline_destination_target(uuid,uuid,bigint,uuid) FROM PUBLIC,coreanalytics_app;
GRANT EXECUTE ON FUNCTION ca_studio.c1_pipeline_destination_target(uuid,uuid,bigint,uuid) TO coreanalytics_pipeline_worker;

CREATE FUNCTION ca_studio.c1_pipeline_destination_current(p_run uuid,p_generation bigint)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $current$
DECLARE actor uuid; graph jsonb; ctx jsonb;
BEGIN
 SELECT j.requested_by,d.document#>'{definition,graph}' INTO actor,graph FROM ca_studio.job_run j
 JOIN ca_studio.object_document d ON (d.object_type,d.object_id,d.version)=(j.object_type,j.object_id,j.pipeline_version)
 WHERE j.run_id=p_run AND j.lease_generation=p_generation;
 IF NOT FOUND THEN RETURN false; END IF;
 IF NOT EXISTS(SELECT 1 FROM jsonb_array_elements(graph->'outputs') o WHERE o ? 'destination') THEN RETURN true; END IF;
 ctx:=ca_studio.c1_pipeline_destination_context(actor,graph);
 RETURN ctx IS NOT NULL AND EXISTS(SELECT 1 FROM ca_studio.pipeline_destination_snapshot WHERE run_id=p_run AND lease_generation=p_generation
   AND connection_id=(ctx->>'connection_id')::uuid AND authorization_token=encode(public.digest(convert_to(ctx::text,'UTF8'),'sha256'),'hex'));
END $current$;
REVOKE ALL ON FUNCTION ca_studio.c1_pipeline_destination_current(uuid,bigint) FROM PUBLIC,coreanalytics_app,coreanalytics_pipeline_worker;

-- Receipt validation is independent of Parquet output registration.
CREATE FUNCTION ca_studio.c1_pipeline_external_receipt(p_run uuid,p_manifest jsonb)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $receipt$
DECLARE graph jsonb; o jsonb; d jsonb; r jsonb; metrics jsonb; k text;
BEGIN
 SELECT doc.document#>'{definition,graph}' INTO graph FROM ca_studio.job_run j
 JOIN ca_studio.object_document doc ON (doc.object_type,doc.object_id,doc.version)=(j.object_type,j.object_id,j.pipeline_version)
 WHERE j.run_id=p_run AND j.object_type='PIPELINE';
 IF NOT FOUND OR jsonb_array_length(graph->'outputs')<>1 OR jsonb_array_length(p_manifest->'outputs')<>1 THEN RETURN false; END IF;
 o:=graph#>'{outputs,0}'; d:=o->'destination'; r:=p_manifest#>'{outputs,0}'; metrics:=r->'metrics';
 IF jsonb_typeof(d) IS DISTINCT FROM 'object' OR jsonb_typeof(r) IS DISTINCT FROM 'object' OR r ? 'path' OR
   r->>'id' IS DISTINCT FROM o->>'id' OR r->>'name' IS DISTINCT FROM o->>'name' OR r->>'kind' IS DISTINCT FROM d->>'kind' OR
   r->>'connection_id' IS DISTINCT FROM d->>'connection_id' OR r#>>'{schema,type}' IS DISTINCT FROM 'struct' OR
   jsonb_typeof(r#>'{schema,fields}') IS DISTINCT FROM 'array' OR jsonb_typeof(metrics) IS DISTINCT FROM 'object' THEN RETURN false; END IF;
 IF d->>'kind'='typesense' THEN
   IF r->>'collection' IS DISTINCT FROM d->>'collection' THEN RETURN false; END IF;
 ELSE
   IF r->>'target_schema' IS DISTINCT FROM d->>'schema' OR r->>'table' IS DISTINCT FROM d->>'table' OR r->>'mode' IS DISTINCT FROM d->>'mode' THEN RETURN false; END IF;
 END IF;
 FOREACH k IN ARRAY ARRAY['records_read','records_transformed','records_written','records_rejected','records_uncertain','retries'] LOOP
   IF jsonb_typeof(metrics->k) IS DISTINCT FROM 'number' OR coalesce(metrics->>k,'') !~ '^(0|[1-9][0-9]{0,17})$' THEN RETURN false; END IF;
 END LOOP;
 RETURN metrics->>'records_rejected'='0' AND metrics->>'records_uncertain'='0' AND metrics->'records_transformed'=metrics->'records_written'
   AND coalesce(metrics->>'finalize_failed','false')='false';
EXCEPTION WHEN data_exception THEN RETURN false;
END $receipt$;
REVOKE ALL ON FUNCTION ca_studio.c1_pipeline_external_receipt(uuid,jsonb) FROM PUBLIC,coreanalytics_app,coreanalytics_pipeline_worker;

DO $guard$
DECLARE actual text;
BEGIN
 SELECT prosrc INTO actual FROM pg_proc WHERE oid='ca_studio.c1_pipeline_direct_sources_ready(uuid,jsonb)'::regprocedure AND prosecdef;
 IF actual IS DISTINCT FROM $baseline$
DECLARE source jsonb;
BEGIN
    IF p_actor IS NULL OR jsonb_typeof(p_graph) IS DISTINCT FROM 'object'
       OR jsonb_typeof(p_graph->'sources') IS DISTINCT FROM 'array'
       OR jsonb_array_length(p_graph->'sources')=0
       OR jsonb_typeof(p_graph->'outputs') IS DISTINCT FROM 'array'
       OR EXISTS (SELECT 1 FROM jsonb_array_elements(p_graph->'outputs') output WHERE output ? 'destination') THEN
        RETURN false;
    END IF;
    FOR source IN SELECT value FROM jsonb_array_elements(p_graph->'sources') LOOP
        IF source->>'kind'='fixed' THEN CONTINUE; END IF;
        IF source->>'kind' IS DISTINCT FROM 'dataset' OR
            ca_studio.c1_pipeline_input_context(p_actor,(source->>'dataset_id')::uuid) IS NULL THEN RETURN false; END IF;
    END LOOP;
    RETURN true;
EXCEPTION WHEN data_exception THEN RETURN false;
END
$baseline$ THEN RAISE EXCEPTION 'Unexpected baseline: c1_pipeline_direct_sources_ready(uuid,jsonb)'; END IF;
 EXECUTE $definition$CREATE OR REPLACE FUNCTION ca_studio.c1_pipeline_direct_sources_ready(p_actor uuid,p_graph jsonb)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $ready$
DECLARE source jsonb;
BEGIN
    IF p_actor IS NULL OR jsonb_typeof(p_graph) IS DISTINCT FROM 'object'
       OR jsonb_typeof(p_graph->'sources') IS DISTINCT FROM 'array'
       OR jsonb_array_length(p_graph->'sources')=0
       OR jsonb_typeof(p_graph->'outputs') IS DISTINCT FROM 'array'
       OR NOT ca_studio.c1_pipeline_destinations_ready(p_actor,p_graph) THEN
        RETURN false;
    END IF;
    FOR source IN SELECT value FROM jsonb_array_elements(p_graph->'sources') LOOP
        IF source->>'kind'='fixed' THEN CONTINUE; END IF;
        IF source->>'kind' IS DISTINCT FROM 'dataset' OR
            ca_studio.c1_pipeline_input_context(p_actor,(source->>'dataset_id')::uuid) IS NULL THEN RETURN false; END IF;
    END LOOP;
    RETURN true;
EXCEPTION WHEN data_exception THEN RETURN false;
END
$ready$;$definition$;
END $guard$;

DO $guard$
DECLARE actual text;
BEGIN
 SELECT prosrc INTO actual FROM pg_proc WHERE oid='ca_studio.c1_native_pipeline_draft(uuid,uuid,bigint,uuid,text,text)'::regprocedure AND prosecdef;
 IF actual IS DISTINCT FROM $baseline$
DECLARE
    v_key bytea;
    v_context text;
    v_payload jsonb;
    v_action text;
    v_acl jsonb;
    v_role text;
    v_version integer;
    v_doc jsonb;
    v_status text;
    v_rows jsonb;
    v_name text;
    v_state text;
    v_now timestamptz := clock_timestamp();
    v_denied jsonb := '{"success":false,"code":"PIPELINE_ACCESS_DENIED"}';
BEGIN
    IF current_database()<>'coreanalytics' OR session_user<>'coreanalytics_app'
       OR p_actor IS NULL OR p_epoch IS NULL OR p_nonce IS NULL
       OR abs(extract(epoch FROM v_now)-p_epoch)>30 OR p_payload IS NULL
       OR octet_length(p_payload)>520000 OR p_signature IS NULL
       OR p_signature !~ '^[a-f0-9]{64}$' THEN RETURN v_denied; END IF;
    SELECT secret INTO v_key FROM ca_studio_preview.signing_secret WHERE singleton=1;
    v_context := p_actor::text||'|PIPELINE|'||coalesce(p_id::text,'*')||'|'||p_epoch||'|'||p_nonce;
    IF v_key IS NULL OR encode(public.hmac(convert_to('studio-pipeline-draft-v1|'||v_context||'|'||p_payload,'UTF8'),v_key,'sha256'),'hex') <> p_signature THEN RETURN v_denied; END IF;
    v_payload := p_payload::jsonb;
    v_action := v_payload->>'action';
    IF v_action='LIST' AND p_id IS NULL THEN
        v_acl := ca_studio.c1_native_preview_read(p_actor,'PIPELINE',NULL,p_epoch,p_nonce,
            encode(public.hmac(convert_to(v_context,'UTF8'),v_key,'sha256'),'hex'));
        IF (v_acl->>'success') IS DISTINCT FROM 'true' THEN RETURN v_denied; END IF;
        SELECT coalesce(jsonb_agg(jsonb_build_object('pipeline_id',c.object_id,'pipeline_name',c.object_name,
            'version',c.current_version,'updated_at',c.updated_at) ORDER BY c.updated_at DESC),'[]')
        INTO v_rows FROM jsonb_array_elements(v_acl->'data') visible
        JOIN ca_studio.object_catalog c ON c.object_type='PIPELINE' AND c.object_id=(visible->>'object_id')::uuid
        WHERE c.object_status='NATIVE_DRAFT';
        RETURN jsonb_build_object('success',true,'data',v_rows);
    ELSIF v_action='CREATE' THEN
        IF p_id IS NULL THEN RETURN v_denied; END IF;
        v_acl := ca_studio.c1_native_preview_read(p_actor,'PIPELINE',NULL,p_epoch,p_nonce,
            encode(public.hmac(convert_to(p_actor::text||'|PIPELINE|*|'||p_epoch||'|'||p_nonce,'UTF8'),v_key,'sha256'),'hex'));
        IF (v_acl->>'success') IS DISTINCT FROM 'true' THEN RETURN v_denied; END IF;
    ELSIF v_action IN ('GET','UPDATE') AND p_id IS NOT NULL THEN
        IF v_action='UPDATE' THEN
            PERFORM 1 FROM ca_studio.object_owner WHERE object_type='PIPELINE' AND object_id=p_id FOR UPDATE;
        END IF;
        v_acl := ca_studio.c1_native_preview_read(p_actor,'PIPELINE',p_id,p_epoch,p_nonce,
            encode(public.hmac(convert_to(v_context,'UTF8'),v_key,'sha256'),'hex'));
        v_role := v_acl#>>'{data,0,effective_role}';
        IF v_role IS NULL OR (v_action='UPDATE' AND v_role NOT IN ('OWNER','ADMIN','EDITOR')) THEN RETURN v_denied; END IF;
        SELECT current_version,object_status INTO v_version,v_status FROM ca_studio.object_catalog WHERE object_type='PIPELINE' AND object_id=p_id;
        IF v_status IS DISTINCT FROM 'NATIVE_DRAFT' THEN RETURN v_denied; END IF;
        IF v_action='GET' THEN
            SELECT document->'definition' INTO v_doc FROM ca_studio.object_document
            WHERE object_type='PIPELINE' AND object_id=p_id AND version=v_version;
            IF v_doc IS NULL THEN RETURN '{"success":false,"code":"PIPELINE_DEFINITION_UNAVAILABLE"}'; END IF;
            RETURN jsonb_build_object('success',true,'pipeline_id',p_id,'pipeline_name',(SELECT object_name FROM ca_studio.object_catalog WHERE object_type='PIPELINE' AND object_id=p_id),'version',v_version,'document',v_doc);
        END IF;
        IF v_version IS DISTINCT FROM (v_payload->>'expected_version')::integer THEN
            RETURN '{"success":false,"code":"PIPELINE_VERSION_CONFLICT"}';
        END IF;
    ELSE RETURN v_denied;
    END IF;
    v_name := btrim(v_payload->>'name');
    v_doc := v_payload->'document';
    IF coalesce(length(v_name),0) NOT BETWEEN 1 AND 150 OR jsonb_typeof(v_doc) IS DISTINCT FROM 'object'
       OR jsonb_typeof(v_doc->'nodes') IS DISTINCT FROM 'array'
       OR jsonb_typeof(v_doc->'edges') IS DISTINCT FROM 'array'
       OR NOT (v_doc ? 'graph') THEN
       RETURN '{"success":false,"code":"PIPELINE_INPUT_INVALID"}';
    END IF;
    v_state:='NATIVE_DRAFT';
    IF v_doc->'graph'<>'null'::jsonb THEN
        IF jsonb_typeof(v_doc->'graph') IS DISTINCT FROM 'object'
           OR jsonb_typeof(v_doc#>'{graph,sources}') IS DISTINCT FROM 'array'
           OR jsonb_typeof(v_doc#>'{graph,outputs}') IS DISTINCT FROM 'array'
           OR jsonb_array_length(v_doc#>'{graph,sources}')=0
           OR EXISTS (SELECT 1 FROM jsonb_array_elements(v_doc#>'{graph,sources}') source
                      WHERE source->>'kind' NOT IN ('fixed','dataset') OR source->>'kind' IS NULL OR (source->>'kind'='dataset' AND coalesce(source->>'dataset_id','') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'))
           OR EXISTS (SELECT 1 FROM jsonb_array_elements(v_doc#>'{graph,outputs}') output
                      WHERE output ? 'destination') THEN
            RETURN '{"success":false,"code":"PIPELINE_NATIVE_SOURCE_UNAVAILABLE"}';
        END IF;
        IF NOT ca_studio.c1_pipeline_output_dependencies_ready(p_actor,p_id,v_doc->'graph') THEN RETURN '{"success":false,"code":"PIPELINE_NATIVE_SOURCE_UNAVAILABLE"}'; END IF;
        v_state:='NATIVE_EXECUTABLE';
    END IF;
    v_now := clock_timestamp();
    IF abs(extract(epoch FROM v_now)-p_epoch)>30 THEN RETURN v_denied; END IF;
    INSERT INTO ca_studio.access_request_nonce VALUES(p_nonce,to_timestamp(p_epoch+31)) ON CONFLICT DO NOTHING;
    IF NOT FOUND THEN RETURN v_denied; END IF;
    DELETE FROM ca_studio.access_request_nonce WHERE nonce IN (
        SELECT nonce FROM ca_studio.access_request_nonce WHERE expires_at<v_now
        ORDER BY expires_at LIMIT 100 FOR UPDATE SKIP LOCKED
    );
    IF v_action='CREATE' THEN
        v_version:=1;
        INSERT INTO ca_studio.object_catalog(object_type,object_id,object_name,object_status,created_by)
        VALUES('PIPELINE',p_id,v_name,'NATIVE_DRAFT',p_actor);
        INSERT INTO ca_studio.object_owner(object_type,object_id,owner_user_id) VALUES('PIPELINE',p_id,p_actor);
    ELSE
        v_version:=v_version+1;
        UPDATE ca_studio.object_catalog SET object_name=v_name,current_version=v_version,updated_at=now()
        WHERE object_type='PIPELINE' AND object_id=p_id;
    END IF;
    INSERT INTO ca_studio.object_document(object_type,object_id,version,document,created_by)
    VALUES('PIPELINE',p_id,v_version,jsonb_build_object('source','POSTGRES_NATIVE',
        'definition_state',v_state,'source_version',v_version,'definition',v_doc),p_actor);
    INSERT INTO ca_studio.change_audit(actor_user_id,action,object_type,object_id,result_code)
    VALUES(p_actor,'PIPELINE_DRAFT_SAVE','PIPELINE',p_id,'OK');
    RETURN jsonb_build_object('success',true,'pipeline_id',p_id,'pipeline_name',v_name,'version',v_version);
END
$baseline$ THEN RAISE EXCEPTION 'Unexpected baseline: c1_native_pipeline_draft(uuid,uuid,bigint,uuid,text,text)'; END IF;
 EXECUTE $definition$CREATE OR REPLACE FUNCTION ca_studio.c1_native_pipeline_draft(
    p_actor uuid, p_id uuid, p_epoch bigint, p_nonce uuid,
    p_payload text, p_signature text
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $pipeline$
DECLARE
    v_key bytea;
    v_context text;
    v_payload jsonb;
    v_action text;
    v_acl jsonb;
    v_role text;
    v_version integer;
    v_doc jsonb;
    v_status text;
    v_rows jsonb;
    v_name text;
    v_state text;
    v_now timestamptz := clock_timestamp();
    v_denied jsonb := '{"success":false,"code":"PIPELINE_ACCESS_DENIED"}';
BEGIN
    IF current_database()<>'coreanalytics' OR session_user<>'coreanalytics_app'
       OR p_actor IS NULL OR p_epoch IS NULL OR p_nonce IS NULL
       OR abs(extract(epoch FROM v_now)-p_epoch)>30 OR p_payload IS NULL
       OR octet_length(p_payload)>520000 OR p_signature IS NULL
       OR p_signature !~ '^[a-f0-9]{64}$' THEN RETURN v_denied; END IF;
    SELECT secret INTO v_key FROM ca_studio_preview.signing_secret WHERE singleton=1;
    v_context := p_actor::text||'|PIPELINE|'||coalesce(p_id::text,'*')||'|'||p_epoch||'|'||p_nonce;
    IF v_key IS NULL OR encode(public.hmac(convert_to('studio-pipeline-draft-v1|'||v_context||'|'||p_payload,'UTF8'),v_key,'sha256'),'hex') <> p_signature THEN RETURN v_denied; END IF;
    v_payload := p_payload::jsonb;
    v_action := v_payload->>'action';
    IF v_action='LIST' AND p_id IS NULL THEN
        v_acl := ca_studio.c1_native_preview_read(p_actor,'PIPELINE',NULL,p_epoch,p_nonce,
            encode(public.hmac(convert_to(v_context,'UTF8'),v_key,'sha256'),'hex'));
        IF (v_acl->>'success') IS DISTINCT FROM 'true' THEN RETURN v_denied; END IF;
        SELECT coalesce(jsonb_agg(jsonb_build_object('pipeline_id',c.object_id,'pipeline_name',c.object_name,
            'version',c.current_version,'updated_at',c.updated_at) ORDER BY c.updated_at DESC),'[]')
        INTO v_rows FROM jsonb_array_elements(v_acl->'data') visible
        JOIN ca_studio.object_catalog c ON c.object_type='PIPELINE' AND c.object_id=(visible->>'object_id')::uuid
        WHERE c.object_status='NATIVE_DRAFT';
        RETURN jsonb_build_object('success',true,'data',v_rows);
    ELSIF v_action='CREATE' THEN
        IF p_id IS NULL THEN RETURN v_denied; END IF;
        v_acl := ca_studio.c1_native_preview_read(p_actor,'PIPELINE',NULL,p_epoch,p_nonce,
            encode(public.hmac(convert_to(p_actor::text||'|PIPELINE|*|'||p_epoch||'|'||p_nonce,'UTF8'),v_key,'sha256'),'hex'));
        IF (v_acl->>'success') IS DISTINCT FROM 'true' THEN RETURN v_denied; END IF;
    ELSIF v_action IN ('GET','UPDATE') AND p_id IS NOT NULL THEN
        IF v_action='UPDATE' THEN
            PERFORM 1 FROM ca_studio.object_owner WHERE object_type='PIPELINE' AND object_id=p_id FOR UPDATE;
        END IF;
        v_acl := ca_studio.c1_native_preview_read(p_actor,'PIPELINE',p_id,p_epoch,p_nonce,
            encode(public.hmac(convert_to(v_context,'UTF8'),v_key,'sha256'),'hex'));
        v_role := v_acl#>>'{data,0,effective_role}';
        IF v_role IS NULL OR (v_action='UPDATE' AND v_role NOT IN ('OWNER','ADMIN','EDITOR')) THEN RETURN v_denied; END IF;
        SELECT current_version,object_status INTO v_version,v_status FROM ca_studio.object_catalog WHERE object_type='PIPELINE' AND object_id=p_id;
        IF v_status IS DISTINCT FROM 'NATIVE_DRAFT' THEN RETURN v_denied; END IF;
        IF v_action='GET' THEN
            SELECT document->'definition' INTO v_doc FROM ca_studio.object_document
            WHERE object_type='PIPELINE' AND object_id=p_id AND version=v_version;
            IF v_doc IS NULL THEN RETURN '{"success":false,"code":"PIPELINE_DEFINITION_UNAVAILABLE"}'; END IF;
            RETURN jsonb_build_object('success',true,'pipeline_id',p_id,'pipeline_name',(SELECT object_name FROM ca_studio.object_catalog WHERE object_type='PIPELINE' AND object_id=p_id),'version',v_version,'document',v_doc);
        END IF;
        IF v_version IS DISTINCT FROM (v_payload->>'expected_version')::integer THEN
            RETURN '{"success":false,"code":"PIPELINE_VERSION_CONFLICT"}';
        END IF;
    ELSE RETURN v_denied;
    END IF;
    v_name := btrim(v_payload->>'name');
    v_doc := v_payload->'document';
    IF coalesce(length(v_name),0) NOT BETWEEN 1 AND 150 OR jsonb_typeof(v_doc) IS DISTINCT FROM 'object'
       OR jsonb_typeof(v_doc->'nodes') IS DISTINCT FROM 'array'
       OR jsonb_typeof(v_doc->'edges') IS DISTINCT FROM 'array'
       OR NOT (v_doc ? 'graph') THEN
       RETURN '{"success":false,"code":"PIPELINE_INPUT_INVALID"}';
    END IF;
    v_state:='NATIVE_DRAFT';
    IF v_doc->'graph'<>'null'::jsonb THEN
        IF jsonb_typeof(v_doc->'graph') IS DISTINCT FROM 'object'
           OR jsonb_typeof(v_doc#>'{graph,sources}') IS DISTINCT FROM 'array'
           OR jsonb_typeof(v_doc#>'{graph,outputs}') IS DISTINCT FROM 'array'
           OR jsonb_array_length(v_doc#>'{graph,sources}')=0
           OR EXISTS (SELECT 1 FROM jsonb_array_elements(v_doc#>'{graph,sources}') source
                      WHERE source->>'kind' NOT IN ('fixed','dataset') OR source->>'kind' IS NULL OR (source->>'kind'='dataset' AND coalesce(source->>'dataset_id','') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'))
           OR NOT ca_studio.c1_pipeline_destinations_ready(p_actor,v_doc->'graph') THEN
            RETURN '{"success":false,"code":"PIPELINE_NATIVE_SOURCE_UNAVAILABLE"}';
        END IF;
        IF NOT ca_studio.c1_pipeline_output_dependencies_ready(p_actor,p_id,v_doc->'graph') THEN RETURN '{"success":false,"code":"PIPELINE_NATIVE_SOURCE_UNAVAILABLE"}'; END IF;
        v_state:='NATIVE_EXECUTABLE';
    END IF;
    v_now := clock_timestamp();
    IF abs(extract(epoch FROM v_now)-p_epoch)>30 THEN RETURN v_denied; END IF;
    INSERT INTO ca_studio.access_request_nonce VALUES(p_nonce,to_timestamp(p_epoch+31)) ON CONFLICT DO NOTHING;
    IF NOT FOUND THEN RETURN v_denied; END IF;
    DELETE FROM ca_studio.access_request_nonce WHERE nonce IN (
        SELECT nonce FROM ca_studio.access_request_nonce WHERE expires_at<v_now
        ORDER BY expires_at LIMIT 100 FOR UPDATE SKIP LOCKED
    );
    IF v_action='CREATE' THEN
        v_version:=1;
        INSERT INTO ca_studio.object_catalog(object_type,object_id,object_name,object_status,created_by)
        VALUES('PIPELINE',p_id,v_name,'NATIVE_DRAFT',p_actor);
        INSERT INTO ca_studio.object_owner(object_type,object_id,owner_user_id) VALUES('PIPELINE',p_id,p_actor);
    ELSE
        v_version:=v_version+1;
        UPDATE ca_studio.object_catalog SET object_name=v_name,current_version=v_version,updated_at=now()
        WHERE object_type='PIPELINE' AND object_id=p_id;
    END IF;
    INSERT INTO ca_studio.object_document(object_type,object_id,version,document,created_by)
    VALUES('PIPELINE',p_id,v_version,jsonb_build_object('source','POSTGRES_NATIVE',
        'definition_state',v_state,'source_version',v_version,'definition',v_doc),p_actor);
    INSERT INTO ca_studio.change_audit(actor_user_id,action,object_type,object_id,result_code)
    VALUES(p_actor,'PIPELINE_DRAFT_SAVE','PIPELINE',p_id,'OK');
    RETURN jsonb_build_object('success',true,'pipeline_id',p_id,'pipeline_name',v_name,'version',v_version);
END
$pipeline$;$definition$;
END $guard$;

DO $guard$
DECLARE actual text;
BEGIN
 SELECT prosrc INTO actual FROM pg_proc WHERE oid='ca_studio.c1_native_pipeline_submit(uuid,uuid,integer,uuid,bigint,uuid,text)'::regprocedure AND prosecdef;
 IF actual IS DISTINCT FROM $baseline$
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
    IF NOT ca_studio.c1_pipeline_direct_sources_ready(p_actor,v_doc->'graph') OR NOT ca_studio.c1_pipeline_output_dependencies_ready(p_actor,p_pipeline,v_doc->'graph') THEN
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
$baseline$ THEN RAISE EXCEPTION 'Unexpected baseline: c1_native_pipeline_submit(uuid,uuid,integer,uuid,bigint,uuid,text)'; END IF;
 EXECUTE $definition$CREATE OR REPLACE FUNCTION ca_studio.c1_native_pipeline_submit(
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
    IF NOT ca_studio.c1_pipeline_direct_sources_ready(p_actor,v_doc->'graph') OR NOT ca_studio.c1_pipeline_output_dependencies_ready(p_actor,p_pipeline,v_doc->'graph') THEN
        RETURN '{"success":false,"code":"PIPELINE_NATIVE_SOURCE_UNAVAILABLE"}';
    END IF;
    IF NOT ca_studio.c1_pipeline_destinations_ready(p_actor,v_doc->'graph') THEN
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
$submit$;$definition$;
END $guard$;

DO $guard$
DECLARE actual text;
BEGIN
 SELECT prosrc INTO actual FROM pg_proc WHERE oid='ca_studio.c1_pipeline_execution_authorize(uuid,uuid,bigint)'::regprocedure AND prosecdef;
 IF actual IS DISTINCT FROM $baseline$
DECLARE v_allowed boolean;
BEGIN
    IF EXISTS (SELECT 1 FROM ca_studio.job_run WHERE run_id=p_run AND object_type='DATASET') THEN
        RETURN EXISTS (
            SELECT 1 FROM ca_studio.job_run j JOIN ca_studio.object_catalog c
              ON c.object_type='DATASET' AND c.object_id=j.object_id
             AND c.object_status='NATIVE_STORED_DATASET' AND c.current_version=j.pipeline_version
            WHERE j.run_id=p_run AND j.object_type='DATASET' AND j.run_status='RUNNING'
              AND j.worker_id=p_worker AND j.lease_generation=p_generation
              AND j.lease_expires_at>clock_timestamp() AND NOT j.cancel_requested
              AND ca_studio.c1_pipeline_input_context(j.requested_by,j.object_id,true) IS NOT NULL
        );
    END IF;
    SELECT EXISTS (
        SELECT 1 FROM ca_studio.job_run j
        JOIN ca_studio.object_catalog c ON (c.object_type,c.object_id)=(j.object_type,j.object_id)
        JOIN ca_studio.object_owner o ON (o.object_type,o.object_id)=(j.object_type,j.object_id)
        JOIN ca_studio.object_document d ON (d.object_type,d.object_id,d.version)
            =(j.object_type,j.object_id,j.pipeline_version)
        JOIN ca_identity.user_account u ON u.user_id=j.requested_by AND u.is_active AND NOT u.is_locked
        WHERE j.run_id=p_run AND j.object_type='PIPELINE' AND j.run_status='RUNNING'
          AND j.worker_id=p_worker AND j.lease_generation=p_generation
          AND j.lease_expires_at>clock_timestamp()
          AND d.document->>'definition_state'='NATIVE_EXECUTABLE'
          AND jsonb_typeof(d.document#>'{definition,graph,sources}')='array'
          AND jsonb_array_length(d.document#>'{definition,graph,sources}')>0
          AND ca_studio.c1_pipeline_direct_sources_ready(j.requested_by,d.document#>'{definition,graph}')
          AND ca_studio.c1_pipeline_output_dependencies_ready(j.requested_by,j.object_id,d.document#>'{definition,graph}')
          AND jsonb_typeof(d.document#>'{definition,graph,outputs}')='array'
          AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(d.document#>'{definition,graph,outputs}') output
                          WHERE output ? 'destination')
          AND EXISTS (
              SELECT 1 FROM ca_identity.user_group_member gm
              JOIN ca_identity.user_group g ON g.group_id=gm.group_id AND g.is_active
              JOIN ca_identity.group_menu_access access ON access.group_id=g.group_id AND access.can_view
              JOIN ca_identity.menu menu ON menu.menu_id=access.menu_id AND menu.is_active
              WHERE gm.user_id=j.requested_by AND menu.menu_code='DATA_STUDIO'
          )
          AND (o.owner_user_id=j.requested_by OR EXISTS (
              SELECT 1 FROM ca_identity.user_group_member gm
              JOIN ca_identity.user_group g ON g.group_id=gm.group_id AND g.is_active
              JOIN ca_studio.object_admin_group ag ON ag.group_id=g.group_id
              WHERE gm.user_id=j.requested_by
          ) OR EXISTS (
              SELECT 1 FROM ca_studio.object_share share
              WHERE (share.object_type,share.object_id)=(j.object_type,j.object_id)
                AND share.access_role='EDITOR'
                AND ((share.principal_type='USER' AND share.principal_id=j.requested_by)
                  OR (share.principal_type='GROUP' AND EXISTS (
                      SELECT 1 FROM ca_identity.user_group_member gm
                      JOIN ca_identity.user_group g ON g.group_id=gm.group_id AND g.is_active
                      WHERE gm.user_id=j.requested_by AND gm.group_id=share.principal_id
                  )))
          ))
    ) INTO v_allowed;
    RETURN v_allowed;
EXCEPTION WHEN data_exception THEN
    RETURN false;
END
$baseline$ THEN RAISE EXCEPTION 'Unexpected baseline: c1_pipeline_execution_authorize(uuid,uuid,bigint)'; END IF;
 EXECUTE $definition$CREATE OR REPLACE FUNCTION ca_studio.c1_pipeline_execution_authorize(p_run uuid,p_worker uuid,p_generation bigint)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $authorize$
DECLARE v_allowed boolean;
BEGIN
    IF EXISTS (SELECT 1 FROM ca_studio.job_run WHERE run_id=p_run AND object_type='DATASET') THEN
        RETURN EXISTS (
            SELECT 1 FROM ca_studio.job_run j JOIN ca_studio.object_catalog c
              ON c.object_type='DATASET' AND c.object_id=j.object_id
             AND c.object_status='NATIVE_STORED_DATASET' AND c.current_version=j.pipeline_version
            WHERE j.run_id=p_run AND j.object_type='DATASET' AND j.run_status='RUNNING'
              AND j.worker_id=p_worker AND j.lease_generation=p_generation
              AND j.lease_expires_at>clock_timestamp() AND NOT j.cancel_requested
              AND ca_studio.c1_pipeline_input_context(j.requested_by,j.object_id,true) IS NOT NULL
        );
    END IF;
    SELECT EXISTS (
        SELECT 1 FROM ca_studio.job_run j
        JOIN ca_studio.object_catalog c ON (c.object_type,c.object_id)=(j.object_type,j.object_id)
        JOIN ca_studio.object_owner o ON (o.object_type,o.object_id)=(j.object_type,j.object_id)
        JOIN ca_studio.object_document d ON (d.object_type,d.object_id,d.version)
            =(j.object_type,j.object_id,j.pipeline_version)
        JOIN ca_identity.user_account u ON u.user_id=j.requested_by AND u.is_active AND NOT u.is_locked
        WHERE j.run_id=p_run AND j.object_type='PIPELINE' AND j.run_status='RUNNING'
          AND j.worker_id=p_worker AND j.lease_generation=p_generation
          AND j.lease_expires_at>clock_timestamp()
          AND d.document->>'definition_state'='NATIVE_EXECUTABLE'
          AND jsonb_typeof(d.document#>'{definition,graph,sources}')='array'
          AND jsonb_array_length(d.document#>'{definition,graph,sources}')>0
          AND ca_studio.c1_pipeline_direct_sources_ready(j.requested_by,d.document#>'{definition,graph}')
          AND ca_studio.c1_pipeline_output_dependencies_ready(j.requested_by,j.object_id,d.document#>'{definition,graph}')
          AND jsonb_typeof(d.document#>'{definition,graph,outputs}')='array'
          AND ca_studio.c1_pipeline_destinations_ready(j.requested_by,d.document#>'{definition,graph}')
          AND EXISTS (
              SELECT 1 FROM ca_identity.user_group_member gm
              JOIN ca_identity.user_group g ON g.group_id=gm.group_id AND g.is_active
              JOIN ca_identity.group_menu_access access ON access.group_id=g.group_id AND access.can_view
              JOIN ca_identity.menu menu ON menu.menu_id=access.menu_id AND menu.is_active
              WHERE gm.user_id=j.requested_by AND menu.menu_code='DATA_STUDIO'
          )
          AND (o.owner_user_id=j.requested_by OR EXISTS (
              SELECT 1 FROM ca_identity.user_group_member gm
              JOIN ca_identity.user_group g ON g.group_id=gm.group_id AND g.is_active
              JOIN ca_studio.object_admin_group ag ON ag.group_id=g.group_id
              WHERE gm.user_id=j.requested_by
          ) OR EXISTS (
              SELECT 1 FROM ca_studio.object_share share
              WHERE (share.object_type,share.object_id)=(j.object_type,j.object_id)
                AND share.access_role='EDITOR'
                AND ((share.principal_type='USER' AND share.principal_id=j.requested_by)
                  OR (share.principal_type='GROUP' AND EXISTS (
                      SELECT 1 FROM ca_identity.user_group_member gm
                      JOIN ca_identity.user_group g ON g.group_id=gm.group_id AND g.is_active
                      WHERE gm.user_id=j.requested_by AND gm.group_id=share.principal_id
                  )))
          ))
    ) INTO v_allowed;
    RETURN v_allowed;
EXCEPTION WHEN data_exception THEN
    RETURN false;
END
$authorize$;$definition$;
END $guard$;

DO $guard$
DECLARE actual text;
BEGIN
 SELECT prosrc INTO actual FROM pg_proc WHERE oid='ca_studio.c1_native_pipeline_jobs(uuid,uuid,bigint,uuid,text)'::regprocedure AND prosecdef;
 IF actual IS DISTINCT FROM $baseline$
DECLARE
    v_key bytea;
    v_scope jsonb;
    v_rows jsonb;
    v_denied jsonb := '{"success":false,"code":"PIPELINE_JOB_ACCESS_DENIED"}';
BEGIN
    IF current_database()<>'coreanalytics' OR session_user<>'coreanalytics_app'
       OR p_actor IS NULL OR p_epoch IS NULL OR p_nonce IS NULL
       OR abs(extract(epoch FROM clock_timestamp())-p_epoch)>30
       OR p_signature IS NULL OR p_signature !~ '^[a-f0-9]{64}$' THEN RETURN v_denied; END IF;
    SELECT secret INTO v_key FROM ca_studio_preview.signing_secret WHERE singleton=1;
    IF v_key IS NULL OR encode(public.hmac(convert_to('studio-pipeline-jobs-v1|'||p_actor||'|'||
        coalesce(p_run::text,'*')||'|'||p_epoch||'|'||p_nonce,'UTF8'),v_key,'sha256'),'hex')<>p_signature THEN
        RETURN v_denied;
    END IF;
    v_scope:=ca_studio.c1_native_preview_read(p_actor,'PIPELINE',NULL,p_epoch,p_nonce,
        encode(public.hmac(convert_to(p_actor||'|PIPELINE|*|'||p_epoch||'|'||p_nonce,'UTF8'),v_key,'sha256'),'hex'));
    IF (v_scope->>'success') IS DISTINCT FROM 'true' THEN RETURN v_denied; END IF;
    SELECT coalesce(jsonb_agg(row_to_json(visible_jobs) ORDER BY visible_jobs.created_at DESC,visible_jobs.run_id),'[]'::jsonb)
    INTO v_rows FROM (
        SELECT * FROM (
            SELECT j.run_id,j.object_id AS pipeline_id,j.pipeline_version AS version,
                   j.run_status AS status,j.submitted_at AS created_at,j.started_at,j.finished_at,j.error_code,
                   'native'::text AS provider,c.object_name AS pipeline_name
            FROM ca_studio.job_run j
            JOIN ca_studio.object_catalog c ON c.object_type='PIPELINE' AND c.object_id=j.object_id
            JOIN jsonb_array_elements(v_scope->'data') visible ON visible->>'object_id'=j.object_id::text
            WHERE j.object_type='PIPELINE' AND j.pipeline_version IS NOT NULL
                AND (p_run IS NULL OR j.run_id=p_run)
            UNION ALL
            SELECT old.run_id,c.object_id,old.version,old.status,old.created_at,old.started_at,
                   old.finished_at,old.error_code,'snapshot',c.object_name
            FROM ca_studio.beam_verified_object verified
            JOIN ca_studio.object_catalog c ON c.object_type='PIPELINE'
              AND c.object_id=verified.object_id AND c.current_version=verified.catalog_version
            JOIN jsonb_array_elements(v_scope->'data') visible ON visible->>'object_id'=c.object_id::text
            JOIN ca_studio.beam_pipeline_job_history old ON old.pipeline_id=c.object_id
            WHERE verified.object_type='PIPELINE' AND (p_run IS NULL OR old.run_id=p_run)
                AND NOT EXISTS (SELECT 1 FROM ca_studio.job_run j WHERE j.run_id=old.run_id)
        ) merged ORDER BY created_at DESC,run_id LIMIT 100
    ) visible_jobs;
    IF p_run IS NOT NULL AND jsonb_array_length(v_rows)<>1 THEN RETURN v_denied; END IF;
    RETURN jsonb_build_object('success',true,'data',v_rows);
EXCEPTION WHEN data_exception THEN
    RETURN v_denied;
END
$baseline$ THEN RAISE EXCEPTION 'Unexpected baseline: c1_native_pipeline_jobs(uuid,uuid,bigint,uuid,text)'; END IF;
 EXECUTE $definition$CREATE OR REPLACE FUNCTION ca_studio.c1_native_pipeline_jobs(
    p_actor uuid,p_run uuid,p_epoch bigint,p_nonce uuid,p_signature text
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER
SET search_path=pg_catalog,pg_temp AS $jobs$
DECLARE
    v_key bytea;
    v_scope jsonb;
    v_rows jsonb;
    v_denied jsonb := '{"success":false,"code":"PIPELINE_JOB_ACCESS_DENIED"}';
BEGIN
    IF current_database()<>'coreanalytics' OR session_user<>'coreanalytics_app'
       OR p_actor IS NULL OR p_epoch IS NULL OR p_nonce IS NULL
       OR abs(extract(epoch FROM clock_timestamp())-p_epoch)>30
       OR p_signature IS NULL OR p_signature !~ '^[a-f0-9]{64}$' THEN RETURN v_denied; END IF;
    SELECT secret INTO v_key FROM ca_studio_preview.signing_secret WHERE singleton=1;
    IF v_key IS NULL OR encode(public.hmac(convert_to('studio-pipeline-jobs-v1|'||p_actor||'|'||
        coalesce(p_run::text,'*')||'|'||p_epoch||'|'||p_nonce,'UTF8'),v_key,'sha256'),'hex')<>p_signature THEN
        RETURN v_denied;
    END IF;
    v_scope:=ca_studio.c1_native_preview_read(p_actor,'PIPELINE',NULL,p_epoch,p_nonce,
        encode(public.hmac(convert_to(p_actor||'|PIPELINE|*|'||p_epoch||'|'||p_nonce,'UTF8'),v_key,'sha256'),'hex'));
    IF (v_scope->>'success') IS DISTINCT FROM 'true' THEN RETURN v_denied; END IF;
    SELECT coalesce(jsonb_agg(row_to_json(visible_jobs) ORDER BY visible_jobs.created_at DESC,visible_jobs.run_id),'[]'::jsonb)
    INTO v_rows FROM (
        SELECT * FROM (
            SELECT j.run_id,j.object_id AS pipeline_id,j.pipeline_version AS version,
                   j.run_status AS status,j.submitted_at AS created_at,j.started_at,j.finished_at,j.error_code,
                   'native'::text AS provider,c.object_name AS pipeline_name,
                   CASE WHEN EXISTS(SELECT 1 FROM ca_studio.pipeline_destination_snapshot s WHERE s.run_id=j.run_id)
                         AND j.run_status='SUCCEEDED' THEN 1 ELSE NULL END AS output_count,
                   CASE WHEN j.run_status='SUCCEEDED' AND EXISTS(SELECT 1 FROM ca_studio.pipeline_destination_snapshot s WHERE s.run_id=j.run_id)
                        THEN jsonb_build_array(jsonb_build_object('metrics',j.result_manifest#>'{outputs,0,metrics}'))::text ELSE NULL END AS integration_metrics_json
            FROM ca_studio.job_run j
            JOIN ca_studio.object_catalog c ON c.object_type='PIPELINE' AND c.object_id=j.object_id
            JOIN jsonb_array_elements(v_scope->'data') visible ON visible->>'object_id'=j.object_id::text
            WHERE j.object_type='PIPELINE' AND j.pipeline_version IS NOT NULL
                AND (p_run IS NULL OR j.run_id=p_run)
            UNION ALL
            SELECT old.run_id,c.object_id,old.version,old.status,old.created_at,old.started_at,
                   old.finished_at,old.error_code,'snapshot',c.object_name,NULL::integer,NULL::text
            FROM ca_studio.beam_verified_object verified
            JOIN ca_studio.object_catalog c ON c.object_type='PIPELINE'
              AND c.object_id=verified.object_id AND c.current_version=verified.catalog_version
            JOIN jsonb_array_elements(v_scope->'data') visible ON visible->>'object_id'=c.object_id::text
            JOIN ca_studio.beam_pipeline_job_history old ON old.pipeline_id=c.object_id
            WHERE verified.object_type='PIPELINE' AND (p_run IS NULL OR old.run_id=p_run)
                AND NOT EXISTS (SELECT 1 FROM ca_studio.job_run j WHERE j.run_id=old.run_id)
        ) merged ORDER BY created_at DESC,run_id LIMIT 100
    ) visible_jobs;
    IF p_run IS NOT NULL AND jsonb_array_length(v_rows)<>1 THEN RETURN v_denied; END IF;
    RETURN jsonb_build_object('success',true,'data',v_rows);
EXCEPTION WHEN data_exception THEN
    RETURN v_denied;
END
$jobs$;$definition$;
END $guard$;

DO $guard$
DECLARE actual text;
BEGIN
 SELECT prosrc INTO actual FROM pg_proc WHERE oid='ca_studio.c1_pipeline_complete(uuid,uuid,bigint,text,jsonb,text)'::regprocedure AND prosecdef;
 IF actual IS DISTINCT FROM $baseline$
DECLARE
    v_status text;
    v_cancelled boolean;
    v_output jsonb;
    v_path text;
    v_index integer := 0;
BEGIN
    IF p_run IS NULL OR p_worker IS NULL OR p_generation IS NULL
       OR p_status IS NULL OR p_status NOT IN ('SUCCEEDED','FAILED','CANCELLED')
       OR (p_manifest IS NOT NULL AND (jsonb_typeof(p_manifest)<>'object'
           OR octet_length(p_manifest::text)>1048576))
       OR (p_error IS NOT NULL AND p_error !~ '^[A-Z][A-Z0-9_]{1,63}$')
       OR (p_status='SUCCEEDED' AND (p_manifest IS NULL OR p_error IS NOT NULL
           OR jsonb_typeof(p_manifest->'outputs') IS DISTINCT FROM 'array'
           OR jsonb_array_length(p_manifest->'outputs')>6))
       OR (p_status<>'SUCCEEDED' AND p_manifest IS NOT NULL) THEN
        RAISE EXCEPTION 'PIPELINE_COMPLETION_INVALID';
    END IF;
    IF p_status='SUCCEEDED' THEN
        SELECT cancel_requested INTO v_cancelled FROM ca_studio.job_run
        WHERE run_id=p_run AND object_type IN ('PIPELINE','DATASET') AND run_status='RUNNING'
            AND worker_id=p_worker AND lease_generation=p_generation AND lease_expires_at>clock_timestamp()
        FOR UPDATE;
        IF NOT FOUND THEN RAISE EXCEPTION 'PIPELINE_LEASE_LOST'; END IF;
        IF NOT v_cancelled AND NOT (ca_studio.c1_pipeline_execution_authorize(p_run,p_worker,p_generation)
            AND ca_studio.c1_pipeline_bound_inputs_current(p_run,p_generation)) THEN
            p_status := 'FAILED';
            p_manifest := NULL;
            p_error := 'BATCH_SOURCE_AUTHORIZATION_CHANGED';
        END IF;
    END IF;
    UPDATE ca_studio.job_run SET
        run_status=CASE WHEN cancel_requested THEN 'CANCELLED' ELSE p_status END,
        result_manifest=CASE WHEN cancel_requested THEN NULL ELSE p_manifest END,
        error_code=CASE WHEN cancel_requested THEN NULL ELSE p_error END,
        worker_id=NULL,lease_expires_at=NULL,finished_at=clock_timestamp()
    WHERE run_id=p_run AND object_type IN ('PIPELINE','DATASET') AND run_status='RUNNING'
        AND worker_id=p_worker AND lease_generation=p_generation
        AND lease_expires_at>clock_timestamp()
    RETURNING run_status INTO v_status;
    IF NOT FOUND THEN RAISE EXCEPTION 'PIPELINE_LEASE_LOST'; END IF;
    IF v_status='SUCCEEDED' THEN
        IF EXISTS (SELECT 1 FROM ca_studio.job_run WHERE run_id=p_run AND object_type='DATASET')
           AND (jsonb_array_length(p_manifest->'outputs')<>1
                OR p_manifest#>>'{outputs,0,id}' IS DISTINCT FROM 'output') THEN
            RAISE EXCEPTION 'PIPELINE_OUTPUT_INVALID';
        END IF;
        FOR v_output IN SELECT value FROM jsonb_array_elements(p_manifest->'outputs')
        LOOP
            v_path := p_run::text||'/output-'||v_index;
            IF jsonb_typeof(v_output) IS DISTINCT FROM 'object'
               OR coalesce(length(v_output->>'id'),0) NOT BETWEEN 1 AND 80
               OR coalesce(length(btrim(v_output->>'name')),0) NOT BETWEEN 1 AND 150
               OR v_output->>'path' IS DISTINCT FROM v_path
               OR jsonb_typeof(v_output->'row_count') IS DISTINCT FROM 'number'
               OR (v_output->>'row_count') !~ '^(0|[1-9][0-9]{0,17})$'
               OR jsonb_typeof(v_output->'schema') IS DISTINCT FROM 'object'
               OR v_output->'schema'->>'type' IS DISTINCT FROM 'struct'
               OR jsonb_typeof(v_output->'schema'->'fields') IS DISTINCT FROM 'array' THEN
                RAISE EXCEPTION 'PIPELINE_OUTPUT_INVALID';
            END IF;
            INSERT INTO ca_studio.pipeline_output(run_id,output_node_id,output_name,storage_path,row_count,schema_json)
            VALUES(p_run,v_output->>'id',v_output->>'name',v_path,
                   (v_output->>'row_count')::bigint,v_output->'schema');
            v_index:=v_index+1;
        END LOOP;
    END IF;
    RETURN v_status;
END
$baseline$ THEN RAISE EXCEPTION 'Unexpected baseline: c1_pipeline_complete(uuid,uuid,bigint,text,jsonb,text)'; END IF;
 EXECUTE $definition$CREATE OR REPLACE FUNCTION ca_studio.c1_pipeline_complete(
    p_run uuid,p_worker uuid,p_generation bigint,p_status text,p_manifest jsonb,p_error text
) RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $complete$
DECLARE
    v_status text;
    v_cancelled boolean;
    v_output jsonb;
    v_path text;
    v_index integer := 0;
BEGIN
    IF p_run IS NULL OR p_worker IS NULL OR p_generation IS NULL
       OR p_status IS NULL OR p_status NOT IN ('SUCCEEDED','FAILED','CANCELLED')
       OR (p_manifest IS NOT NULL AND (jsonb_typeof(p_manifest)<>'object'
           OR octet_length(p_manifest::text)>1048576))
       OR (p_error IS NOT NULL AND p_error !~ '^[A-Z][A-Z0-9_]{1,63}$')
       OR (p_status='SUCCEEDED' AND (p_manifest IS NULL OR p_error IS NOT NULL
           OR jsonb_typeof(p_manifest->'outputs') IS DISTINCT FROM 'array'
           OR jsonb_array_length(p_manifest->'outputs')>6))
       OR (p_status<>'SUCCEEDED' AND p_manifest IS NOT NULL) THEN
        RAISE EXCEPTION 'PIPELINE_COMPLETION_INVALID';
    END IF;
    IF p_status='SUCCEEDED' THEN
        SELECT cancel_requested INTO v_cancelled FROM ca_studio.job_run
        WHERE run_id=p_run AND object_type IN ('PIPELINE','DATASET') AND run_status='RUNNING'
            AND worker_id=p_worker AND lease_generation=p_generation AND lease_expires_at>clock_timestamp()
        FOR UPDATE;
        IF NOT FOUND THEN RAISE EXCEPTION 'PIPELINE_LEASE_LOST'; END IF;
        IF NOT v_cancelled AND NOT (ca_studio.c1_pipeline_execution_authorize(p_run,p_worker,p_generation)
            AND ca_studio.c1_pipeline_bound_inputs_current(p_run,p_generation)
            AND ca_studio.c1_pipeline_destination_current(p_run,p_generation)) THEN
            p_status := 'FAILED';
            p_manifest := NULL;
            p_error := 'BATCH_SOURCE_AUTHORIZATION_CHANGED';
        END IF;
    END IF;
    UPDATE ca_studio.job_run SET
        run_status=CASE WHEN cancel_requested THEN 'CANCELLED' ELSE p_status END,
        result_manifest=CASE WHEN cancel_requested THEN NULL ELSE p_manifest END,
        error_code=CASE WHEN cancel_requested THEN NULL ELSE p_error END,
        worker_id=NULL,lease_expires_at=NULL,finished_at=clock_timestamp()
    WHERE run_id=p_run AND object_type IN ('PIPELINE','DATASET') AND run_status='RUNNING'
        AND worker_id=p_worker AND lease_generation=p_generation
        AND lease_expires_at>clock_timestamp()
    RETURNING run_status INTO v_status;
    IF NOT FOUND THEN RAISE EXCEPTION 'PIPELINE_LEASE_LOST'; END IF;
    IF v_status='SUCCEEDED' THEN
        IF EXISTS (SELECT 1 FROM ca_studio.pipeline_destination_snapshot s WHERE s.run_id=p_run AND s.lease_generation=p_generation) THEN
            IF NOT ca_studio.c1_pipeline_external_receipt(p_run,p_manifest) THEN RAISE EXCEPTION 'PIPELINE_OUTPUT_INVALID'; END IF;
            RETURN v_status;
        END IF;
        IF EXISTS (SELECT 1 FROM ca_studio.job_run WHERE run_id=p_run AND object_type='DATASET')
           AND (jsonb_array_length(p_manifest->'outputs')<>1
                OR p_manifest#>>'{outputs,0,id}' IS DISTINCT FROM 'output') THEN
            RAISE EXCEPTION 'PIPELINE_OUTPUT_INVALID';
        END IF;
        FOR v_output IN SELECT value FROM jsonb_array_elements(p_manifest->'outputs')
        LOOP
            v_path := p_run::text||'/output-'||v_index;
            IF jsonb_typeof(v_output) IS DISTINCT FROM 'object'
               OR coalesce(length(v_output->>'id'),0) NOT BETWEEN 1 AND 80
               OR coalesce(length(btrim(v_output->>'name')),0) NOT BETWEEN 1 AND 150
               OR v_output->>'path' IS DISTINCT FROM v_path
               OR jsonb_typeof(v_output->'row_count') IS DISTINCT FROM 'number'
               OR (v_output->>'row_count') !~ '^(0|[1-9][0-9]{0,17})$'
               OR jsonb_typeof(v_output->'schema') IS DISTINCT FROM 'object'
               OR v_output->'schema'->>'type' IS DISTINCT FROM 'struct'
               OR jsonb_typeof(v_output->'schema'->'fields') IS DISTINCT FROM 'array' THEN
                RAISE EXCEPTION 'PIPELINE_OUTPUT_INVALID';
            END IF;
            INSERT INTO ca_studio.pipeline_output(run_id,output_node_id,output_name,storage_path,row_count,schema_json)
            VALUES(p_run,v_output->>'id',v_output->>'name',v_path,
                   (v_output->>'row_count')::bigint,v_output->'schema');
            v_index:=v_index+1;
        END LOOP;
    END IF;
    RETURN v_status;
END
$complete$;$definition$;
END $guard$;

COMMIT;
