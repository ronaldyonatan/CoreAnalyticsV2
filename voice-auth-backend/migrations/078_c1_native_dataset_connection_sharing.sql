-- Read the native sharing state and search active recipients for Connections and Datasets.
-- Mutations continue through c1_native_change_access.
CREATE FUNCTION ca_studio.c1_native_source_sharing(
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
$sharing$;
REVOKE ALL ON FUNCTION ca_studio.c1_native_source_sharing(uuid,text,uuid,bigint,uuid,text,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION ca_studio.c1_native_source_sharing(uuid,text,uuid,bigint,uuid,text,text) TO coreanalytics_app;
