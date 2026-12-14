-- Query revisions remain private; the dataset owner or authorized admin may
-- read or update them through a signed request. The worker is version-pinned.
CREATE TABLE IF NOT EXISTS ca_studio.native_sql_query_history (
    dataset_id uuid NOT NULL REFERENCES ca_studio.dataset_source_binding(dataset_id),
    version integer NOT NULL CHECK (version > 0),
    query_text text NOT NULL CHECK (length(query_text) BETWEEN 1 AND 32000),
    changed_by uuid NOT NULL REFERENCES ca_identity.user_account(user_id),
    changed_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY(dataset_id,version)
);
REVOKE ALL ON ca_studio.native_sql_query_history FROM PUBLIC,coreanalytics_app;

CREATE OR REPLACE FUNCTION ca_studio.c1_native_sqlserver_query_edit(
    p_actor uuid,p_dataset uuid,p_epoch bigint,p_nonce uuid,p_payload text,p_signature text
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $edit$
DECLARE
    key bytea; command jsonb; operation text; context jsonb; catalog ca_studio.object_catalog%ROWTYPE;
    doc jsonb; old_query text; new_query text; next_version integer;
    denied CONSTANT jsonb := '{"success":false,"code":"NATIVE_DATASET_ACCESS_DENIED"}';
BEGIN
    IF current_database()<>'coreanalytics' OR session_user<>'coreanalytics_app'
       OR p_actor IS NULL OR p_dataset IS NULL OR p_epoch IS NULL OR p_nonce IS NULL
       OR abs(extract(epoch FROM clock_timestamp())-p_epoch)>30 OR p_payload IS NULL
       OR octet_length(p_payload)>65536 OR p_signature IS NULL OR p_signature !~ '^[a-f0-9]{64}$' THEN RETURN denied; END IF;
    SELECT secret INTO key FROM ca_studio_preview.signing_secret WHERE singleton=1;
    IF key IS NULL OR encode(public.hmac(convert_to('studio-native-query-edit-v1|'||p_actor||'|'||p_dataset||'|'||
        p_epoch||'|'||p_nonce||'|'||p_payload,'UTF8'),key,'sha256'),'hex')<>p_signature THEN RETURN denied; END IF;
    command:=p_payload::jsonb; operation:=command->>'action';
    IF operation NOT IN ('GET','UPDATE') THEN RETURN denied; END IF;
    IF operation='UPDATE' THEN
        PERFORM 1 FROM ca_studio.object_owner WHERE object_type='DATASET' AND object_id=p_dataset FOR UPDATE;
    END IF;
    context:=ca_studio.c1_pipeline_input_context(p_actor,p_dataset,true);
    IF context IS NULL OR context->>'source_kind'<>'QUERY' OR context->>'connector_type'<>'sqlserver'
       OR context->>'query_text' IS NULL THEN RETURN denied; END IF;
    SELECT * INTO catalog FROM ca_studio.object_catalog WHERE object_type='DATASET' AND object_id=p_dataset;
    IF NOT FOUND THEN RETURN denied; END IF;
    IF operation='GET' THEN
        RETURN jsonb_build_object('success',true,'data',jsonb_build_object('dataset_id',p_dataset,
            'connection_id',context->>'connection_id','version',catalog.current_version,'query',context->>'query_text'));
    END IF;
    IF (command->>'expected_version')::integer IS DISTINCT FROM catalog.current_version THEN
        RETURN '{"success":false,"code":"NATIVE_DATASET_VERSION_CONFLICT"}'; END IF;
    IF EXISTS (SELECT 1 FROM ca_studio.job_run WHERE object_type='DATASET' AND object_id=p_dataset AND run_status IN ('QUEUED','RUNNING')) THEN
        RETURN '{"success":false,"code":"NATIVE_DATASET_JOB_ACTIVE"}'; END IF;
    new_query:=command->>'query';
    IF jsonb_typeof(command->'query') IS DISTINCT FROM 'string' OR length(btrim(new_query)) NOT BETWEEN 1 AND 32000
       OR octet_length(new_query)>64000 THEN RETURN denied; END IF;
    IF abs(extract(epoch FROM clock_timestamp())-p_epoch)>30 THEN RETURN denied; END IF;
    INSERT INTO ca_studio.access_request_nonce VALUES(p_nonce,to_timestamp(p_epoch+31)) ON CONFLICT DO NOTHING;
    IF NOT FOUND THEN RETURN denied; END IF;
    SELECT d.document,q.query_text INTO doc,old_query FROM ca_studio.object_document d
    JOIN ca_studio.dataset_query_definition q ON q.dataset_id=d.object_id
    WHERE d.object_type='DATASET' AND d.object_id=p_dataset AND d.version=catalog.current_version;
    IF NOT FOUND THEN RETURN denied; END IF;
    INSERT INTO ca_studio.native_sql_query_history(dataset_id,version,query_text,changed_by)
        VALUES(p_dataset,catalog.current_version,old_query,p_actor) ON CONFLICT DO NOTHING;
    next_version:=catalog.current_version+1;
    doc:=doc||jsonb_build_object('query_text_digest',encode(public.digest(convert_to(new_query,'UTF8'),'sha256'),'hex'),
                                  'catalog_action','QUERY_UPDATE');
    INSERT INTO ca_studio.object_document(object_type,object_id,version,document,created_by)
        VALUES('DATASET',p_dataset,next_version,doc,p_actor);
    UPDATE ca_studio.dataset_source_binding SET source_document_version=next_version WHERE dataset_id=p_dataset;
    UPDATE ca_studio.dataset_query_definition SET query_text=new_query WHERE dataset_id=p_dataset;
    UPDATE ca_studio.object_catalog SET current_version=next_version,updated_at=clock_timestamp()
        WHERE object_type='DATASET' AND object_id=p_dataset;
    INSERT INTO ca_studio.change_audit(actor_user_id,action,object_type,object_id,result_code)
        VALUES(p_actor,'NATIVE_SQL_QUERY_UPDATE','DATASET',p_dataset,'OK');
    RETURN jsonb_build_object('success',true,'data',jsonb_build_object('version',next_version));
EXCEPTION WHEN data_exception THEN RETURN denied;
END
$edit$;
REVOKE ALL ON FUNCTION ca_studio.c1_native_sqlserver_query_edit(uuid,uuid,bigint,uuid,text,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION ca_studio.c1_native_sqlserver_query_edit(uuid,uuid,bigint,uuid,text,text) TO coreanalytics_app;
