-- Catalog management leaves the source address and downstream dependencies intact.
CREATE TABLE ca_studio.native_dataset_archive (
    dataset_id uuid PRIMARY KEY REFERENCES ca_studio.dataset_source_binding(dataset_id),
    archived_at timestamptz NOT NULL DEFAULT now()
);
REVOKE ALL ON ca_studio.native_dataset_archive FROM PUBLIC,coreanalytics_app;

CREATE FUNCTION ca_studio.c1_native_dataset_management(
    p_actor uuid,p_dataset uuid,p_epoch bigint,p_nonce uuid,p_payload text,p_signature text
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $management$
DECLARE
    signing_key bytea;
    signing_context text;
    command jsonb;
    operation text;
    scope jsonb;
    catalog ca_studio.object_catalog%ROWTYPE;
    definition jsonb;
    archived boolean;
    next_version integer;
    next_name text;
    description text;
    denied CONSTANT jsonb := '{"success":false,"code":"NATIVE_DATASET_ACCESS_DENIED"}';
    conflict CONSTANT jsonb := '{"success":false,"code":"DATASET_VERSION_CONFLICT"}';
BEGIN
    IF current_database()<>'coreanalytics' OR session_user<>'coreanalytics_app'
       OR p_actor IS NULL OR p_epoch IS NULL OR p_nonce IS NULL
       OR abs(extract(epoch FROM clock_timestamp())-p_epoch)>30
       OR p_payload IS NULL OR octet_length(p_payload)>16000
       OR p_signature IS NULL OR p_signature !~ '^[a-f0-9]{64}$' THEN RETURN denied; END IF;
    SELECT secret INTO signing_key FROM ca_studio_preview.signing_secret WHERE singleton=1;
    signing_context := p_actor||'|DATASET|'||coalesce(p_dataset::text,'*')||'|'||p_epoch||'|'||p_nonce;
    IF signing_key IS NULL OR encode(public.hmac(
        convert_to('studio-dataset-management-v1|'||signing_context||'|'||p_payload,'UTF8'),
        signing_key,'sha256'),'hex')<>p_signature THEN RETURN denied; END IF;
    command := p_payload::jsonb;
    operation := command->>'action';
    IF operation IS NULL OR operation NOT IN ('LIST','ALL','ARCHIVED','GET','UPDATE','ARCHIVE','RESTORE')
        OR ((operation IN ('LIST','ALL','ARCHIVED')) IS DISTINCT FROM (p_dataset IS NULL)) THEN RETURN denied; END IF;

    IF operation IN ('LIST','ALL','ARCHIVED') THEN
        scope := ca_studio.c1_native_direct_catalog(p_actor,p_epoch,p_nonce,
            encode(public.hmac(convert_to(signing_context,'UTF8'),signing_key,'sha256'),'hex'));
        IF scope->>'success' IS DISTINCT FROM 'true' THEN RETURN denied; END IF;
        RETURN jsonb_build_object('success',true,'data',(
            SELECT coalesce(jsonb_agg(item||jsonb_build_object('archived',a.dataset_id IS NOT NULL,
                'version',c.current_version,'updated_at',c.updated_at) ORDER BY c.created_at DESC,c.object_id),'[]'::jsonb)
            FROM jsonb_array_elements(scope->'data') AS item
            JOIN ca_studio.object_catalog c ON c.object_type='DATASET' AND c.object_id=(item->>'dataset_id')::uuid
            LEFT JOIN ca_studio.native_dataset_archive a ON a.dataset_id=c.object_id
            WHERE operation='ALL' OR (a.dataset_id IS NOT NULL)=(operation='ARCHIVED')
        ));
    END IF;

    IF operation<>'GET' THEN
        PERFORM 1 FROM ca_studio.object_owner WHERE object_type='DATASET' AND object_id=p_dataset FOR UPDATE;
    END IF;
    scope := ca_studio.c1_native_preview_read(p_actor,'DATASET',p_dataset,p_epoch,p_nonce,
        encode(public.hmac(convert_to(signing_context,'UTF8'),signing_key,'sha256'),'hex'));
    IF scope#>>'{data,0,effective_role}' IS DISTINCT FROM 'OWNER' THEN RETURN denied; END IF;
    SELECT c.* INTO catalog FROM ca_studio.object_catalog c
    JOIN ca_studio.dataset_source_binding b ON b.dataset_id=c.object_id
        AND b.source_document_version=c.current_version AND b.access_mode='DIRECT'
    WHERE c.object_type='DATASET' AND c.object_id=p_dataset AND c.object_status='NATIVE_DIRECT_DATASET';
    IF NOT FOUND THEN RETURN denied; END IF;
    SELECT d.document INTO definition FROM ca_studio.object_document d WHERE d.object_type='DATASET'
        AND d.object_id=p_dataset AND d.version=catalog.current_version;
    IF definition->>'source' IS DISTINCT FROM 'POSTGRES_NATIVE' THEN RETURN denied; END IF;
    SELECT EXISTS (SELECT 1 FROM ca_studio.native_dataset_archive WHERE dataset_id=p_dataset) INTO archived;

    IF operation='GET' THEN
        RETURN jsonb_build_object('success',true,'data',jsonb_build_object('version',catalog.current_version,
            'dataset_name',catalog.object_name,'description',coalesce(definition->>'description',''),'archived',archived,
            'history',(SELECT coalesce(jsonb_agg(to_jsonb(revision) ORDER BY revision.version DESC),'[]'::jsonb)
                FROM (SELECT d.version,d.created_at,coalesce(d.document->>'catalog_action','CREATE') AS action
                      FROM ca_studio.object_document d WHERE d.object_type='DATASET' AND d.object_id=p_dataset
                      ORDER BY d.version DESC LIMIT 20) revision)));
    END IF;
    IF catalog.current_version IS DISTINCT FROM (command->>'expected_version')::integer THEN RETURN conflict; END IF;
    IF (operation='ARCHIVE' AND archived) OR (operation='RESTORE' AND NOT archived) THEN
        RETURN jsonb_build_object('success',true,'data',jsonb_build_object('version',catalog.current_version,'archived',archived));
    END IF;
    next_name := catalog.object_name;
    IF operation='UPDATE' THEN
        next_name := btrim(command->>'dataset_name');
        description := command->>'description';
        IF coalesce(length(next_name),0) NOT BETWEEN 1 AND 150 OR description IS NULL OR length(description)>1000 THEN
            RETURN '{"success":false,"code":"NATIVE_DATASET_INPUT_INVALID"}';
        END IF;
        PERFORM pg_advisory_xact_lock(44111,hashtext(lower(next_name)));
        IF EXISTS (SELECT 1 FROM ca_studio.object_catalog WHERE object_type='DATASET'
            AND object_status='NATIVE_DIRECT_DATASET' AND lower(object_name)=lower(next_name)
            AND object_id<>p_dataset) THEN RETURN '{"success":false,"code":"NATIVE_DATASET_DUPLICATE"}'; END IF;
        definition := definition||jsonb_build_object('description',description);
    END IF;

    IF abs(extract(epoch FROM clock_timestamp())-p_epoch)>30 THEN RETURN denied; END IF;
    INSERT INTO ca_studio.access_request_nonce VALUES(p_nonce,to_timestamp(p_epoch+31)) ON CONFLICT DO NOTHING;
    IF NOT FOUND THEN RETURN denied; END IF;
    DELETE FROM ca_studio.access_request_nonce WHERE nonce IN (
        SELECT nonce FROM ca_studio.access_request_nonce WHERE expires_at<clock_timestamp()
        ORDER BY expires_at LIMIT 100 FOR UPDATE SKIP LOCKED
    );

    next_version := catalog.current_version+1;
    IF operation='ARCHIVE' THEN
        INSERT INTO ca_studio.native_dataset_archive(dataset_id) VALUES(p_dataset);
        archived := true;
    ELSIF operation='RESTORE' THEN
        DELETE FROM ca_studio.native_dataset_archive WHERE dataset_id=p_dataset;
        archived := false;
    END IF;
    INSERT INTO ca_studio.object_document(object_type,object_id,version,document,created_by)
    VALUES ('DATASET',p_dataset,next_version,definition||jsonb_build_object('source_version',next_version,
        'catalog_archived',archived,'dataset_name',next_name,'catalog_action',operation),p_actor);
    UPDATE ca_studio.dataset_source_binding SET source_document_version=next_version WHERE dataset_id=p_dataset;
    UPDATE ca_studio.object_catalog SET object_name=next_name,current_version=next_version,updated_at=now()
        WHERE object_type='DATASET' AND object_id=p_dataset;
    INSERT INTO ca_studio.change_audit(actor_user_id,action,object_type,object_id,result_code)
    VALUES (p_actor,'NATIVE_DATASET_'||operation,'DATASET',p_dataset,'OK');
    RETURN jsonb_build_object('success',true,'data',jsonb_build_object(
        'version',next_version,'archived',archived,'updated_at',now()));
EXCEPTION WHEN data_exception THEN RETURN denied;
END
$management$;
REVOKE ALL ON FUNCTION ca_studio.c1_native_dataset_management(uuid,uuid,bigint,uuid,text,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION ca_studio.c1_native_dataset_management(uuid,uuid,bigint,uuid,text,text) TO coreanalytics_app;
