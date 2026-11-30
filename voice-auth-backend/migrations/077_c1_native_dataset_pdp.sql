-- Native Direct SQL dataset policy, independent of the imported BEAM policy.
CREATE FUNCTION ca_studio.c1_native_dataset_pdp(
    p_actor uuid,p_dataset uuid,p_epoch bigint,p_nonce uuid,p_payload text,p_signature text
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $pdp$
DECLARE
    signing_key bytea;
    context text;
    cmd jsonb;
    operation text;
    scope jsonb;
    dataset_role text;
    connection_role text;
    source record;
    rule ca_studio.row_access_policy%ROWTYPE;
    revision integer;
    active boolean;
    definition jsonb;
    restriction jsonb;
    allowed_values jsonb;
    token text;
    target jsonb;
    denied CONSTANT jsonb := '{"success":false,"code":"NATIVE_DATASET_ACCESS_DENIED"}';
    unsupported CONSTANT jsonb := '{"success":false,"code":"ROW_ACCESS_SOURCE_UNSUPPORTED"}';
    conflict CONSTANT jsonb := '{"success":false,"code":"ROW_ACCESS_VERSION_CONFLICT"}';
BEGIN
    IF current_database()<>'coreanalytics' OR session_user<>'coreanalytics_app'
       OR p_actor IS NULL OR p_dataset IS NULL OR p_epoch IS NULL OR p_nonce IS NULL
       OR abs(extract(epoch FROM clock_timestamp())-p_epoch)>30
       OR p_payload IS NULL OR octet_length(p_payload)>1800000
       OR p_signature IS NULL OR p_signature !~ '^[a-f0-9]{64}$' THEN RETURN denied; END IF;
    SELECT secret INTO signing_key FROM ca_studio_preview.signing_secret WHERE singleton=1;
    context := p_actor||'|DATASET|'||p_dataset||'|'||p_epoch||'|'||p_nonce;
    IF signing_key IS NULL OR encode(public.hmac(convert_to('studio-dataset-pdp-v1|'||context||'|'||p_payload,
        'UTF8'),signing_key,'sha256'),'hex')<>p_signature THEN RETURN denied; END IF;
    cmd := p_payload::jsonb;
    operation := cmd->>'action';
    IF operation IS NULL OR operation NOT IN ('GET','SAVE','STATE','RESOLVE','RECHECK','DIRECTORY') THEN RETURN denied; END IF;

    IF operation IN ('SAVE','STATE') THEN
        PERFORM 1 FROM ca_studio.object_owner WHERE object_type='DATASET' AND object_id=p_dataset FOR UPDATE;
    END IF;
    scope := ca_studio.c1_native_preview_read(p_actor,'DATASET',p_dataset,p_epoch,p_nonce,
        encode(public.hmac(convert_to(context,'UTF8'),signing_key,'sha256'),'hex'));
    dataset_role := scope#>>'{data,0,effective_role}';
    IF dataset_role IS NULL OR (operation NOT IN ('RESOLVE','RECHECK') AND dataset_role<>'OWNER') THEN RETURN denied; END IF;

    SELECT b.connection_id,b.source_kind,b.source_schema,b.source_name,b.source_type,m AS metadata,
           c.current_version AS dataset_version,co.current_version AS connection_version
    INTO source
    FROM ca_studio.object_catalog c
    JOIN ca_studio.dataset_source_binding b ON b.dataset_id=c.object_id AND b.source_document_version=c.current_version
    JOIN ca_studio.connection_metadata m USING(connection_id)
    JOIN ca_studio.object_catalog co ON co.object_type='CONNECTION' AND co.object_id=m.connection_id
    WHERE c.object_type='DATASET' AND c.object_id=p_dataset AND c.object_status='NATIVE_DIRECT_DATASET'
        AND b.access_mode='DIRECT';
    IF NOT FOUND THEN RETURN denied; END IF;
    IF source.source_kind<>'RELATION' OR (source.metadata).connector_type NOT IN ('postgresql','sqlserver') THEN
        RETURN unsupported;
    END IF;
    context := p_actor||'|CONNECTION|'||source.connection_id||'|'||p_epoch||'|'||p_nonce;
    scope := ca_studio.c1_native_preview_read(p_actor,'CONNECTION',source.connection_id,p_epoch,p_nonce,
        encode(public.hmac(convert_to(context,'UTF8'),signing_key,'sha256'),'hex'));
    connection_role := scope#>>'{data,0,effective_role}';
    IF connection_role IS NULL THEN RETURN denied; END IF;

    SELECT * INTO rule FROM ca_studio.row_access_policy WHERE dataset_id=p_dataset;
    revision := coalesce(rule.version,0);
    active := coalesce(rule.enabled,false);
    IF operation IN ('RESOLVE','RECHECK') THEN
        IF NOT active AND (dataset_role NOT IN ('OWNER','ADMIN') OR connection_role NOT IN ('OWNER','ADMIN')) THEN
            RETURN denied;
        END IF;
        IF NOT (source.metadata).is_active OR (source.metadata).credential_state<>'READY' THEN
            RETURN '{"success":false,"code":"NATIVE_CONNECTION_INACTIVE"}';
        END IF;
        SELECT jsonb_build_object(
            'target',jsonb_build_object('connector_type',(source.metadata).connector_type,
                'server_host',(source.metadata).server_host,'server_port',(source.metadata).server_port,
                'database_name',(source.metadata).database_name,'login_username',(source.metadata).login_username,
                'encrypt_transport',(source.metadata).encrypt_transport,'trust_server_certificate',(source.metadata).trust_server_certificate,
                'connection_timeout_seconds',(source.metadata).connection_timeout_seconds),
            'nonce_hex',encode(v.nonce,'hex'),'ciphertext_hex',encode(v.ciphertext,'hex'))
        INTO target FROM ca_studio.connection_vault v WHERE v.connection_id=source.connection_id AND v.key_version=2;
        IF target IS NULL THEN RETURN denied; END IF;

        restriction := '{"protected":false}';
        IF active THEN
            IF rule.policy->>'format' IS DISTINCT FROM 'NATIVE_DIRECT_V1'
                OR coalesce(length(rule.policy->>'column'),0) NOT BETWEEN 1 AND 128
                OR jsonb_typeof(rule.policy->'grants') IS DISTINCT FROM 'array' THEN RETURN denied; END IF;
            SELECT coalesce(jsonb_agg(DISTINCT allowed.item ORDER BY allowed.item),'[]'::jsonb) INTO allowed_values
            FROM jsonb_array_elements(rule.policy->'grants') AS grant_item
            CROSS JOIN LATERAL jsonb_array_elements(grant_item->'values') AS allowed(item)
            WHERE (grant_item->>'principal_type'='USER' AND (grant_item->>'principal_id')::uuid=p_actor)
                OR (grant_item->>'principal_type'='GROUP' AND EXISTS (
                    SELECT 1 FROM ca_identity.user_group_member m JOIN ca_identity.user_group g
                      ON g.group_id=m.group_id AND g.is_active
                    WHERE m.user_id=p_actor AND m.group_id=(grant_item->>'principal_id')::uuid));
            restriction := jsonb_build_object('protected',true,'column',rule.policy->>'column','values',allowed_values);
        END IF;
        token := encode(public.hmac(convert_to(jsonb_build_array(p_actor,p_dataset,source.dataset_version,
            source.connection_id,source.connection_version,revision,active,restriction,dataset_role,connection_role,
            target->>'nonce_hex')::text,'UTF8'),signing_key,'sha256'),'hex');
        IF operation='RECHECK' THEN
            IF token IS DISTINCT FROM cmd->>'token' THEN RETURN denied; END IF;
            RETURN '{"success":true}';
        END IF;
        RETURN jsonb_build_object('success',true,'data',target||jsonb_build_object(
            'connection_id',source.connection_id,'connection_version',source.connection_version,'token',token,
            'source',jsonb_build_object('schema',source.source_schema,'name',source.source_name,'type',source.source_type),
            'restriction',restriction));
    END IF;

    IF operation='GET' THEN
        IF revision>0 AND rule.policy->>'format' IS DISTINCT FROM 'NATIVE_DIRECT_V1' THEN RETURN denied; END IF;
        RETURN jsonb_build_object('success',true,'data',jsonb_build_object('dataset_id',p_dataset,
            'version',revision,'active',active,'enforcement_ready',true,
            'column',coalesce(rule.policy->>'column',''),'grants',coalesce(rule.policy->'grants','[]'::jsonb)));
    END IF;
    IF operation='DIRECTORY' THEN
        IF coalesce(cmd->>'principal_type','') NOT IN ('USER','GROUP') OR
            coalesce((cmd->>'page')::integer,0) NOT BETWEEN 1 AND 100 OR coalesce(length(cmd->>'search'),0)>100 THEN
            RETURN denied;
        END IF;
        RETURN jsonb_build_object('success',true,'data',(
            SELECT coalesce(jsonb_agg(entry ORDER BY sort_name,id),'[]'::jsonb)
            FROM (SELECT *
              FROM (
                SELECT u.user_id AS id,u.display_name AS sort_name,
                    jsonb_build_object('user_id',u.user_id,'display_name',u.display_name,'username',u.username) AS entry
                FROM ca_identity.user_account u
                WHERE cmd->>'principal_type'='USER' AND u.is_active AND NOT u.is_locked
                    AND (length(btrim(cmd->>'search'))>=2 OR u.user_id=p_actor OR EXISTS (
                       SELECT 1 FROM ca_studio.object_share s WHERE s.object_type='DATASET' AND s.object_id=p_dataset
                         AND s.principal_type='USER' AND s.principal_id=u.user_id))
                UNION ALL
                SELECT g.group_id,g.group_name,jsonb_build_object('group_id',g.group_id,'display_name',g.group_name)
                FROM ca_identity.user_group g
                WHERE cmd->>'principal_type'='GROUP' AND g.is_active AND (length(btrim(cmd->>'search'))>=2 OR EXISTS (
                       SELECT 1 FROM ca_studio.object_share s WHERE s.object_type='DATASET' AND s.object_id=p_dataset
                         AND s.principal_type='GROUP' AND s.principal_id=g.group_id))
              ) recipients
              WHERE strpos(lower(sort_name),lower(cmd->>'search'))>0 OR cmd->>'search'=''
              ORDER BY sort_name,id LIMIT 30 OFFSET (((cmd->>'page')::integer-1)*30)
            ) page
        ));
    END IF;

    IF revision IS DISTINCT FROM (cmd->>'expected_version')::integer THEN RETURN conflict; END IF;
    IF revision>0 AND rule.policy->>'format' IS DISTINCT FROM 'NATIVE_DIRECT_V1' THEN RETURN denied; END IF;
    IF operation='SAVE' THEN
        IF active THEN RETURN conflict; END IF;
        definition := cmd->'policy';
        IF coalesce(length(definition->>'column'),0) NOT BETWEEN 1 AND 128
            OR jsonb_typeof(definition->'grants') IS DISTINCT FROM 'array'
            OR EXISTS (
                SELECT 1 FROM jsonb_array_elements(definition->'grants') AS item
                WHERE NOT coalesce(
                    (item->>'principal_type'='USER' AND EXISTS (
                        SELECT 1 FROM ca_identity.user_account u
                        WHERE u.user_id=(item->>'principal_id')::uuid AND u.is_active AND NOT u.is_locked))
                    OR (item->>'principal_type'='GROUP' AND EXISTS (
                        SELECT 1 FROM ca_identity.user_group g
                        WHERE g.group_id=(item->>'principal_id')::uuid AND g.is_active)),false)
            ) THEN RETURN denied; END IF;
        definition := definition||'{"format":"NATIVE_DIRECT_V1"}'::jsonb;
    ELSE
        IF revision=0 OR jsonb_typeof(cmd->'active') IS DISTINCT FROM 'boolean' THEN RETURN denied; END IF;
        definition := rule.policy;
        active := (cmd->>'active')::boolean;
        IF active AND jsonb_array_length(definition->'grants')=0 THEN RETURN denied; END IF;
    END IF;
    IF operation='SAVE' OR active THEN
        -- The API verifies the bound column through the active connection first.
        -- Reject changes made after that schema check and serialize with rekey/deactivate.
        PERFORM 1 FROM ca_studio.object_owner WHERE object_type='CONNECTION' AND object_id=source.connection_id FOR SHARE;
        IF source.connection_version IS DISTINCT FROM (cmd->>'connection_version')::integer OR NOT EXISTS (
            SELECT 1 FROM ca_studio.object_catalog c JOIN ca_studio.connection_metadata m ON m.connection_id=c.object_id
            WHERE c.object_type='CONNECTION' AND c.object_id=source.connection_id AND c.current_version=source.connection_version
                AND m.is_active AND m.credential_state='READY') THEN RETURN conflict; END IF;
        scope := ca_studio.c1_native_preview_read(p_actor,'CONNECTION',source.connection_id,p_epoch,p_nonce,
            encode(public.hmac(convert_to(context,'UTF8'),signing_key,'sha256'),'hex'));
        IF scope#>>'{data,0,effective_role}' IS NULL THEN RETURN denied; END IF;
    END IF;
    IF abs(extract(epoch FROM clock_timestamp())-p_epoch)>30 THEN RETURN denied; END IF;
    INSERT INTO ca_studio.access_request_nonce VALUES(p_nonce,to_timestamp(p_epoch+31)) ON CONFLICT DO NOTHING;
    IF NOT FOUND THEN RETURN denied; END IF;
    DELETE FROM ca_studio.access_request_nonce WHERE nonce IN (
        SELECT nonce FROM ca_studio.access_request_nonce WHERE expires_at<clock_timestamp()
        ORDER BY expires_at LIMIT 100 FOR UPDATE SKIP LOCKED);
    INSERT INTO ca_studio.row_access_policy(dataset_id,version,policy,enabled)
        VALUES (p_dataset,revision+1,definition,active)
    ON CONFLICT (dataset_id) DO UPDATE SET version=excluded.version,policy=excluded.policy,
        enabled=excluded.enabled,updated_at=now();
    INSERT INTO ca_studio.change_audit(actor_user_id,action,object_type,object_id,result_code)
        VALUES (p_actor,'DATASET_PDP_'||operation,'DATASET',p_dataset,'OK');
    RETURN jsonb_build_object('success',true,'data',jsonb_build_object('dataset_id',p_dataset,'version',revision+1,'active',active));
EXCEPTION WHEN data_exception THEN RETURN denied;
END
$pdp$;
REVOKE ALL ON FUNCTION ca_studio.c1_native_dataset_pdp(uuid,uuid,bigint,uuid,text,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION ca_studio.c1_native_dataset_pdp(uuid,uuid,bigint,uuid,text,text) TO coreanalytics_app;

-- SQL dataset readers still require access to both the dataset and the connection.
CREATE OR REPLACE FUNCTION ca_studio.c1_native_direct_catalog(
    p_actor uuid, p_epoch bigint, p_nonce uuid, p_signature text
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $catalog$
DECLARE
    v_key bytea;
    v_datasets jsonb;
    v_connections jsonb;
    v_rows jsonb;
    v_denied jsonb := '{"success":false,"code":"NATIVE_DATASET_ACCESS_DENIED"}';
BEGIN
    IF p_actor IS NULL OR p_epoch IS NULL OR p_nonce IS NULL OR p_signature IS NULL THEN
        RETURN v_denied;
    END IF;
    v_datasets := ca_studio.c1_native_preview_read(p_actor,'DATASET',NULL,p_epoch,p_nonce,p_signature);
    IF (v_datasets->>'success') IS DISTINCT FROM 'true' THEN
        RETURN v_denied;
    END IF;
    SELECT secret INTO v_key FROM ca_studio_preview.signing_secret WHERE singleton=1;
    v_connections := ca_studio.c1_native_preview_read(p_actor,'CONNECTION',NULL,p_epoch,p_nonce,
        encode(public.hmac(convert_to(p_actor::text||'|CONNECTION|*|'||p_epoch||'|'||p_nonce,'UTF8'),v_key,'sha256'),'hex'));
    SELECT coalesce(jsonb_agg(jsonb_build_object(
        'dataset_id',c.object_id,'dataset_name',c.object_name,'connection_id',m.connection_id,
        'connection_name',co.object_name,'connector_type',m.connector_type,'source_schema',b.source_schema,
        'source_name',b.source_name,'source_type',b.source_type,'created_at',c.created_at,
        'access_mode','DIRECT','storage_status',CASE WHEN m.is_active THEN 'READY' ELSE 'INACTIVE' END,
        'origin_type','NATIVE_DIRECT','description',d.document->>'description',
        'effective_role',visible->>'effective_role'
    ) ORDER BY c.created_at DESC,c.object_id),'[]') INTO v_rows
    FROM jsonb_array_elements(v_datasets->'data') AS visible
    JOIN ca_studio.object_catalog c ON c.object_type='DATASET' AND c.object_id=(visible->>'object_id')::uuid
    JOIN ca_studio.object_document d ON (d.object_type,d.object_id,d.version)=(c.object_type,c.object_id,c.current_version)
    JOIN ca_studio.dataset_source_binding b ON b.dataset_id=c.object_id AND b.source_document_version=d.version
    JOIN ca_studio.connection_metadata m USING (connection_id)
    JOIN ca_studio.object_catalog co ON co.object_type='CONNECTION' AND co.object_id=m.connection_id
    WHERE c.object_status='NATIVE_DIRECT_DATASET' AND EXISTS (SELECT 1 FROM jsonb_array_elements(v_connections->'data') AS connection
                WHERE connection->>'object_id'=m.connection_id::text
                AND ((b.source_kind='RELATION' AND m.connector_type IN ('sqlserver','postgresql'))
                    OR (connection->>'effective_role' IN ('OWNER','ADMIN') AND visible->>'effective_role' IN ('OWNER','ADMIN'))));
    RETURN jsonb_build_object('success',true,'data',v_rows);
END
$catalog$;

-- Charts use the PDP-aware HTTP query path for SQL relations.
-- Resolve chart source using existing signed native dataset/output gateways.
CREATE OR REPLACE FUNCTION ca_studio.c1_native_chart_source_visible(p_actor uuid,p_config jsonb,p_epoch bigint,p_nonce uuid)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $visible$
DECLARE v_key bytea; v_dataset uuid; v_connection uuid; v_sig text; v_result jsonb; v_sharing_allowed boolean;
BEGIN
 IF jsonb_typeof(p_config) IS DISTINCT FROM 'object' OR coalesce(p_config->>'dataset_id','') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN RETURN false; END IF;
 v_dataset:=(p_config->>'dataset_id')::uuid;
 SELECT secret INTO v_key FROM ca_studio_preview.signing_secret WHERE singleton=1;
 IF v_key IS NULL THEN RETURN false; END IF;
 IF p_config->>'dataset_kind'='DIRECT' THEN
    SELECT b.connection_id,EXISTS (SELECT 1 FROM ca_studio.row_access_policy policy
        WHERE policy.dataset_id=d.object_id AND policy.enabled AND policy.policy->>'format'='NATIVE_DIRECT_V1')
    INTO v_connection,v_sharing_allowed
    FROM ca_studio.dataset_source_binding b
    JOIN ca_studio.object_catalog d ON d.object_type='DATASET' AND d.object_id=b.dataset_id AND d.current_version=b.source_document_version
    JOIN ca_studio.connection_metadata m USING (connection_id)
    WHERE b.dataset_id=v_dataset AND d.object_status='NATIVE_DIRECT_DATASET' AND b.access_mode='DIRECT'
      AND ((b.source_kind='RELATION' AND m.connector_type IN ('sqlserver','postgresql'))
        OR (b.source_kind='COLLECTION' AND m.connector_type='typesense'))
      AND NOT EXISTS (SELECT 1 FROM ca_studio.row_access_policy policy
          WHERE policy.dataset_id=d.object_id AND policy.enabled
            AND (m.connector_type='typesense' OR policy.policy->>'format' IS DISTINCT FROM 'NATIVE_DIRECT_V1'));
    IF v_connection IS NULL THEN RETURN false; END IF;
    v_sig:=encode(public.hmac(convert_to(p_actor||'|DATASET|'||v_dataset||'|'||p_epoch||'|'||p_nonce,'UTF8'),v_key,'sha256'),'hex');
    v_result:=ca_studio.c1_native_preview_read(p_actor,'DATASET',v_dataset,p_epoch,p_nonce,v_sig);
    IF v_result#>>'{data,0,effective_role}' IS NULL
        OR (NOT v_sharing_allowed AND v_result#>>'{data,0,effective_role}' NOT IN ('OWNER','ADMIN')) THEN RETURN false; END IF;
    v_sig:=encode(public.hmac(convert_to(p_actor||'|CONNECTION|'||v_connection||'|'||p_epoch||'|'||p_nonce,'UTF8'),v_key,'sha256'),'hex');
    v_result:=ca_studio.c1_native_preview_read(p_actor,'CONNECTION',v_connection,p_epoch,p_nonce,v_sig);
    IF v_result#>>'{data,0,effective_role}' IS NULL
        OR (NOT v_sharing_allowed AND v_result#>>'{data,0,effective_role}' NOT IN ('OWNER','ADMIN')) THEN RETURN false; END IF;
 ELSIF p_config->>'dataset_kind'='PARQUET' THEN
    v_sig:=encode(public.hmac(convert_to('studio-pipeline-output-v1|'||p_actor||'|'||v_dataset||'|'||p_epoch||'|'||p_nonce,'UTF8'),v_key,'sha256'),'hex');
    v_result:=ca_studio.c1_native_pipeline_outputs(p_actor,v_dataset,p_epoch,p_nonce,v_sig);
 ELSE RETURN false; END IF;
 RETURN coalesce((v_result->>'success')='true' AND jsonb_typeof(v_result->'data')='array'
                 AND jsonb_array_length(v_result->'data')=1,false);
EXCEPTION WHEN data_exception THEN RETURN false;
END
$visible$;
