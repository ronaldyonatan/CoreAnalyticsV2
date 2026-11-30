-- Resolve chart source using existing signed native dataset/output gateways.
CREATE FUNCTION ca_studio.c1_native_chart_source_visible(p_actor uuid,p_config jsonb,p_epoch bigint,p_nonce uuid)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $visible$
DECLARE v_key bytea; v_dataset uuid; v_connection uuid; v_sig text; v_result jsonb;
BEGIN
 IF jsonb_typeof(p_config) IS DISTINCT FROM 'object' OR coalesce(p_config->>'dataset_id','') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN RETURN false; END IF;
 v_dataset:=(p_config->>'dataset_id')::uuid;
 SELECT secret INTO v_key FROM ca_studio_preview.signing_secret WHERE singleton=1;
 IF v_key IS NULL THEN RETURN false; END IF;
 IF p_config->>'dataset_kind'='DIRECT' THEN
    SELECT b.connection_id INTO v_connection FROM ca_studio.dataset_source_binding b JOIN ca_studio.object_catalog d
      ON d.object_type='DATASET' AND d.object_id=b.dataset_id AND d.current_version=b.source_document_version
      WHERE b.dataset_id=v_dataset AND d.object_status='NATIVE_DIRECT_DATASET' AND b.access_mode='DIRECT' AND b.source_kind='RELATION'
        AND NOT EXISTS (SELECT 1 FROM ca_studio.row_access_policy policy WHERE policy.dataset_id=d.object_id AND policy.enabled);
    IF v_connection IS NULL THEN RETURN false; END IF;
    v_sig:=encode(public.hmac(convert_to(p_actor||'|DATASET|'||v_dataset||'|'||p_epoch||'|'||p_nonce,'UTF8'),v_key,'sha256'),'hex');
    v_result:=ca_studio.c1_native_preview_read(p_actor,'DATASET',v_dataset,p_epoch,p_nonce,v_sig);
    IF coalesce(v_result#>>'{data,0,effective_role}','') NOT IN ('OWNER','ADMIN') THEN RETURN false; END IF;
    v_sig:=encode(public.hmac(convert_to(p_actor||'|CONNECTION|'||v_connection||'|'||p_epoch||'|'||p_nonce,'UTF8'),v_key,'sha256'),'hex');
    v_result:=ca_studio.c1_native_preview_read(p_actor,'CONNECTION',v_connection,p_epoch,p_nonce,v_sig);
    IF coalesce(v_result#>>'{data,0,effective_role}','') NOT IN ('OWNER','ADMIN') THEN RETURN false; END IF;
 ELSIF p_config->>'dataset_kind'='PARQUET' THEN
    v_sig:=encode(public.hmac(convert_to('studio-pipeline-output-v1|'||p_actor||'|'||v_dataset||'|'||p_epoch||'|'||p_nonce,'UTF8'),v_key,'sha256'),'hex');
    v_result:=ca_studio.c1_native_pipeline_outputs(p_actor,v_dataset,p_epoch,p_nonce,v_sig);
 ELSE RETURN false; END IF;
 RETURN coalesce((v_result->>'success')='true' AND jsonb_typeof(v_result->'data')='array'
                 AND jsonb_array_length(v_result->'data')=1,false);
EXCEPTION WHEN data_exception THEN RETURN false;
END
$visible$;
REVOKE ALL ON FUNCTION ca_studio.c1_native_chart_source_visible(uuid,jsonb,bigint,uuid) FROM PUBLIC,coreanalytics_app;

CREATE FUNCTION ca_studio.c1_native_chart_draft(p_actor uuid,p_id uuid,p_epoch bigint,p_nonce uuid,p_payload text,p_signature text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $chart$
DECLARE v_key bytea;v_context text;v_payload jsonb;v_action text;v_acl jsonb;v_role text;v_doc jsonb;
        v_name text;v_version integer;v_rows jsonb;v_now timestamptz:=clock_timestamp();
        v_denied jsonb:='{"success":false,"code":"CHART_ACCESS_DENIED"}';
BEGIN
 IF current_database()<>'coreanalytics' OR session_user<>'coreanalytics_app' OR p_actor IS NULL OR p_epoch IS NULL OR p_nonce IS NULL
    OR abs(extract(epoch FROM v_now)-p_epoch)>30 OR p_payload IS NULL OR octet_length(p_payload)>64000
    OR p_signature IS NULL OR p_signature !~ '^[a-f0-9]{64}$' THEN RETURN v_denied; END IF;
 SELECT secret INTO v_key FROM ca_studio_preview.signing_secret WHERE singleton=1;
 v_context:=p_actor||'|CHART|'||coalesce(p_id::text,'*')||'|'||p_epoch||'|'||p_nonce;
 IF v_key IS NULL OR encode(public.hmac(convert_to('studio-chart-draft-v1|'||v_context||'|'||p_payload,'UTF8'),v_key,'sha256'),'hex')<>p_signature THEN RETURN v_denied; END IF;
 v_payload:=p_payload::jsonb;v_action:=v_payload->>'action';
 IF v_action='LIST' AND p_id IS NULL THEN
    v_acl:=ca_studio.c1_native_preview_read(p_actor,'CHART',NULL,p_epoch,p_nonce,encode(public.hmac(convert_to(v_context,'UTF8'),v_key,'sha256'),'hex'));
    IF (v_acl->>'success') IS DISTINCT FROM 'true' THEN RETURN v_denied; END IF;
    SELECT coalesce(jsonb_agg(jsonb_build_object('chart_id',c.object_id,'name',c.object_name,'version',c.current_version,
        'created_at',c.created_at,'updated_at',c.updated_at,'config',d.document->'config') ORDER BY c.updated_at DESC),'[]') INTO v_rows
    FROM jsonb_array_elements(v_acl->'data') visible JOIN ca_studio.object_catalog c
      ON c.object_type='CHART' AND c.object_id=(visible->>'object_id')::uuid
    JOIN ca_studio.object_document d ON (d.object_type,d.object_id,d.version)=(c.object_type,c.object_id,c.current_version)
    WHERE c.object_status='NATIVE_CHART' AND ca_studio.c1_native_chart_source_visible(p_actor,d.document->'config',p_epoch,p_nonce);
    RETURN jsonb_build_object('success',true,'data',v_rows);
 ELSIF v_action='CREATE' AND p_id IS NOT NULL THEN
    v_acl:=ca_studio.c1_native_preview_read(p_actor,'CHART',NULL,p_epoch,p_nonce,
       encode(public.hmac(convert_to(p_actor||'|CHART|*|'||p_epoch||'|'||p_nonce,'UTF8'),v_key,'sha256'),'hex'));
    IF (v_acl->>'success') IS DISTINCT FROM 'true' THEN RETURN v_denied; END IF;
 ELSIF v_action IN ('GET','UPDATE','ARCHIVE') AND p_id IS NOT NULL THEN
    IF v_action IN ('UPDATE','ARCHIVE') THEN PERFORM 1 FROM ca_studio.object_owner WHERE object_type='CHART' AND object_id=p_id FOR UPDATE; END IF;
    v_acl:=ca_studio.c1_native_preview_read(p_actor,'CHART',p_id,p_epoch,p_nonce,encode(public.hmac(convert_to(v_context,'UTF8'),v_key,'sha256'),'hex'));
    v_role:=v_acl#>>'{data,0,effective_role}';
    IF v_role IS NULL OR (v_action='UPDATE' AND v_role NOT IN ('OWNER','EDITOR')) OR (v_action='ARCHIVE' AND v_role<>'OWNER') THEN RETURN v_denied; END IF;
    SELECT c.current_version,d.document->'config' INTO v_version,v_doc FROM ca_studio.object_catalog c
      JOIN ca_studio.object_document d ON (d.object_type,d.object_id,d.version)=(c.object_type,c.object_id,c.current_version)
      WHERE c.object_type='CHART' AND c.object_id=p_id AND c.object_status='NATIVE_CHART';
    IF NOT FOUND OR NOT ca_studio.c1_native_chart_source_visible(p_actor,v_doc,p_epoch,p_nonce) THEN RETURN v_denied; END IF;
    IF v_action='GET' THEN
       RETURN jsonb_build_object('success',true,'data',(SELECT jsonb_build_object('chart_id',object_id,'name',object_name,'version',current_version,'created_at',created_at,'updated_at',updated_at,'config',v_doc) FROM ca_studio.object_catalog WHERE object_type='CHART' AND object_id=p_id));
    END IF;
    IF v_action='UPDATE' AND v_version IS DISTINCT FROM (v_payload->>'expected_version')::integer THEN RETURN '{"success":false,"code":"CHART_VERSION_CONFLICT"}'; END IF;
 ELSE RETURN v_denied; END IF;
 IF v_action<>'ARCHIVE' THEN
    v_name:=btrim(v_payload->>'name');v_doc:=v_payload->'config';
    IF coalesce(length(v_name),0) NOT BETWEEN 1 AND 150 OR NOT ca_studio.c1_native_chart_source_visible(p_actor,v_doc,p_epoch,p_nonce) THEN RETURN v_denied; END IF;
 END IF;
 v_now:=clock_timestamp();IF abs(extract(epoch FROM v_now)-p_epoch)>30 THEN RETURN v_denied; END IF;
 INSERT INTO ca_studio.access_request_nonce VALUES(p_nonce,to_timestamp(p_epoch+31)) ON CONFLICT DO NOTHING;
 IF NOT FOUND THEN RETURN v_denied; END IF;
 IF v_action='ARCHIVE' THEN
    UPDATE ca_studio.object_catalog SET object_status='NATIVE_CHART_ARCHIVED',updated_at=now() WHERE object_type='CHART' AND object_id=p_id;
 ELSIF v_action='CREATE' THEN
    v_version:=1;
    INSERT INTO ca_studio.object_catalog(object_type,object_id,object_name,object_status,created_by) VALUES('CHART',p_id,v_name,'NATIVE_CHART',p_actor);
    INSERT INTO ca_studio.object_owner(object_type,object_id,owner_user_id) VALUES('CHART',p_id,p_actor);
 ELSE
    UPDATE ca_studio.object_catalog SET object_name=v_name,current_version=current_version+1,updated_at=now()
      WHERE object_type='CHART' AND object_id=p_id RETURNING current_version INTO v_version;
 END IF;
 IF v_action<>'ARCHIVE' THEN
    INSERT INTO ca_studio.object_document(object_type,object_id,version,document,created_by)
      VALUES('CHART',p_id,v_version,jsonb_build_object('source','POSTGRES_NATIVE','config',v_doc),p_actor);
 END IF;
 INSERT INTO ca_studio.change_audit(actor_user_id,action,object_type,object_id,result_code)
      VALUES(p_actor,'CHART_'||v_action,'CHART',p_id,'OK');
 RETURN jsonb_build_object('success',true,'chart_id',p_id,'version',v_version);
EXCEPTION WHEN data_exception THEN RETURN v_denied;
END
$chart$;
REVOKE ALL ON FUNCTION ca_studio.c1_native_chart_draft(uuid,uuid,bigint,uuid,text,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION ca_studio.c1_native_chart_draft(uuid,uuid,bigint,uuid,text,text) TO coreanalytics_app;
