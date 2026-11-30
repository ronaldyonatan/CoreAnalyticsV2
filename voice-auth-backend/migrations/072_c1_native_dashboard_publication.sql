-- Publish a saved layout version to the Dashboards folder.
CREATE TABLE ca_studio.dashboard_publication (
    dashboard_id uuid PRIMARY KEY,
    object_type varchar(16) NOT NULL DEFAULT 'DASHBOARD' CHECK (object_type='DASHBOARD'),
    version integer NOT NULL,
    name varchar(150) NOT NULL,
    published_at timestamptz NOT NULL DEFAULT now(),
    FOREIGN KEY (object_type,dashboard_id,version)
        REFERENCES ca_studio.object_document(object_type,object_id,version) ON DELETE CASCADE
);
REVOKE ALL ON ca_studio.dashboard_publication FROM PUBLIC,coreanalytics_app;

CREATE FUNCTION ca_studio.c1_native_dashboard_publication(
    p_actor uuid,p_id uuid,p_epoch bigint,p_nonce uuid,p_payload text,p_signature text
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $publication$
DECLARE
    signing_key bytea;
    signing_context text;
    command jsonb;
    operation text;
    scope jsonb;
    current_version integer;
    current_name text;
    definition jsonb;
    dashboard_role text;
    principal_kind text;
    principal_id uuid;
    access_command text;
    search_text text;
    publication ca_studio.dashboard_publication%ROWTYPE;
    denied CONSTANT jsonb := '{"success":false,"code":"DASHBOARD_ACCESS_DENIED"}';
BEGIN
    IF current_database()<>'coreanalytics' OR session_user<>'coreanalytics_app'
       OR p_actor IS NULL OR p_epoch IS NULL OR p_nonce IS NULL
       OR abs(extract(epoch FROM clock_timestamp())-p_epoch)>30
       OR p_payload IS NULL OR octet_length(p_payload)>1024
       OR p_signature IS NULL OR p_signature !~ '^[a-f0-9]{64}$' THEN
        RETURN denied;
    END IF;
    SELECT secret INTO signing_key FROM ca_studio_preview.signing_secret WHERE singleton=1;
    signing_context := p_actor||'|DASHBOARD|'||coalesce(p_id::text,'*')||'|'||p_epoch||'|'||p_nonce;
    IF signing_key IS NULL OR encode(public.hmac(
       convert_to('studio-dashboard-publication-v1|'||signing_context||'|'||p_payload,'UTF8'),
       signing_key,'sha256'),'hex')<>p_signature THEN
        RETURN denied;
    END IF;
    command := p_payload::jsonb;
    operation := command->>'action';
    IF operation IS NULL OR operation NOT IN ('LIST','GET','STATUS','PUBLISH','UNPUBLISH','SHARES','DIRECTORY','GRANT','REVOKE')
       OR ((operation='LIST') IS DISTINCT FROM (p_id IS NULL)) THEN RETURN denied; END IF;

    -- Draft updates and archives take this same lock.
    IF operation IN ('PUBLISH','UNPUBLISH','GRANT','REVOKE') THEN
        PERFORM 1 FROM ca_studio.object_owner WHERE object_type='DASHBOARD' AND object_id=p_id FOR UPDATE;
    END IF;
    scope := ca_studio.c1_native_preview_read(p_actor,'DASHBOARD',p_id,p_epoch,p_nonce,
        encode(public.hmac(convert_to(signing_context,'UTF8'),signing_key,'sha256'),'hex'));
    IF operation='LIST' THEN
        IF scope->>'success' IS DISTINCT FROM 'true' THEN RETURN denied; END IF;
        RETURN jsonb_build_object('success',true,'data',(
            SELECT coalesce(jsonb_agg(jsonb_build_object('dashboard_id',c.object_id,
                'name',coalesce(pub.name,c.object_name), 'version',coalesce(pub.version,c.current_version),
                'published_version',pub.version,
                'access_level',CASE WHEN visible->>'effective_role'='OWNER' THEN 30 ELSE 10 END) ORDER BY c.updated_at DESC),'[]'::jsonb)
            FROM jsonb_array_elements(scope->'data') visible
            JOIN ca_studio.object_catalog c ON c.object_type='DASHBOARD'
                AND c.object_id=(visible->>'object_id')::uuid
            LEFT JOIN ca_studio.dashboard_publication pub ON pub.dashboard_id=c.object_id
            JOIN ca_studio.object_document d ON (d.object_type,d.object_id,d.version)=
                (c.object_type,c.object_id,coalesce(pub.version,c.current_version))
            WHERE (visible->>'effective_role'='OWNER' OR pub.version IS NOT NULL)
              AND c.object_status='NATIVE_DASHBOARD'
              AND ca_studio.c1_native_dashboard_charts_visible(p_actor,d.document->'definition',p_epoch,p_nonce)
        ));
    END IF;
    dashboard_role := scope#>>'{data,0,effective_role}';
    IF dashboard_role IS NULL OR (operation<>'GET' AND dashboard_role<>'OWNER') THEN RETURN denied; END IF;
    SELECT c.current_version,c.object_name INTO current_version,current_name
    FROM ca_studio.object_catalog c
    WHERE c.object_type='DASHBOARD' AND c.object_id=p_id AND c.object_status='NATIVE_DASHBOARD';
    IF NOT FOUND THEN RETURN denied; END IF;
    SELECT * INTO publication FROM ca_studio.dashboard_publication WHERE dashboard_id=p_id;

    IF operation='STATUS' THEN
        RETURN jsonb_build_object('success',true,'data',jsonb_build_object('published_version',publication.version));
    END IF;
    IF operation='SHARES' THEN
        RETURN jsonb_build_object('success',true,'data',(
            SELECT coalesce(jsonb_agg(jsonb_build_object('id',s.principal_id,'kind',s.principal_type,
                'name',coalesce(u.display_name,u.username,g.group_name,s.principal_id::text)) ORDER BY s.granted_at),'[]'::jsonb)
            FROM ca_studio.object_share s
            LEFT JOIN ca_identity.user_account u ON s.principal_type='USER' AND u.user_id=s.principal_id
            LEFT JOIN ca_identity.user_group g ON s.principal_type='GROUP' AND g.group_id=s.principal_id
            WHERE s.object_type='DASHBOARD' AND s.object_id=p_id
        ));
    END IF;
    IF operation='DIRECTORY' THEN
        principal_kind := command->>'principal_type';
        search_text := lower(btrim(command->>'search'));
        IF principal_kind IS NULL OR principal_kind NOT IN ('USER','GROUP')
           OR coalesce(length(search_text),0) NOT BETWEEN 2 AND 100 THEN RETURN denied; END IF;
        RETURN jsonb_build_object('success',true,'data',(
            SELECT coalesce(jsonb_agg(jsonb_build_object('id',recipient.id,'name',recipient.name,
                'kind',principal_kind) ORDER BY recipient.name,recipient.id),'[]'::jsonb)
            FROM (
                SELECT user_id AS id,concat_ws(' · ',nullif(display_name,username),username) AS name
                FROM ca_identity.user_account
                WHERE principal_kind='USER' AND user_id<>p_actor AND is_active AND NOT is_locked
                  AND strpos(lower(concat_ws(' ',display_name,username)),search_text)>0
                UNION ALL
                SELECT group_id,group_name FROM ca_identity.user_group
                WHERE principal_kind='GROUP' AND is_active
                  AND strpos(lower(concat_ws(' ',group_name,group_code)),search_text)>0
                ORDER BY name,id LIMIT 20
            ) recipient
        ));
    END IF;
    IF operation IN ('GRANT','REVOKE') THEN
        principal_kind := command->>'principal_type';
        principal_id := (command->>'principal_id')::uuid;
        IF principal_kind IS NULL OR principal_kind NOT IN ('USER','GROUP') OR principal_id IS NULL
           OR (operation='GRANT' AND (publication.version IS NULL OR (principal_kind='USER' AND principal_id=p_actor)))
           THEN RETURN denied; END IF;
        access_command := jsonb_build_object('action',CASE operation WHEN 'GRANT' THEN 'SHARE' ELSE 'REVOKE' END,
            'principal_type',principal_kind,'principal_id',principal_id,'access_role','VIEWER')::text;
        IF NOT ca_studio.c1_native_change_access(p_actor,'DASHBOARD',p_id,p_epoch,p_nonce,access_command,
            encode(public.hmac(convert_to('studio-access-v1|'||signing_context||'|'||access_command,'UTF8'),
                signing_key,'sha256'),'hex')) THEN RETURN denied; END IF;
        RETURN '{"success":true,"data":{}}';
    END IF;
    IF operation='GET' THEN
        IF publication.version IS NULL AND dashboard_role<>'OWNER' THEN RETURN denied; END IF;
        SELECT d.document->'definition' INTO definition FROM ca_studio.object_document d
        WHERE d.object_type='DASHBOARD' AND d.object_id=p_id AND d.version=coalesce(publication.version,current_version);
        IF NOT ca_studio.c1_native_dashboard_charts_visible(p_actor,definition,p_epoch,p_nonce) THEN
            RETURN denied;
        END IF;
        RETURN jsonb_build_object('success',true,'data',
            jsonb_build_object('version',coalesce(publication.version,current_version),
                'published_version',publication.version,'name',coalesce(publication.name,current_name),'document',definition,
                'access_level',CASE WHEN dashboard_role='OWNER' THEN 30 ELSE 10 END));
    END IF;
    IF current_version IS DISTINCT FROM (command->>'expected_version')::integer
       OR publication.version IS DISTINCT FROM (command->>'expected_published_version')::integer
       OR NOT (command ? 'expected_published_version') THEN
        RETURN '{"success":false,"code":"DASHBOARD_VERSION_CONFLICT"}';
    END IF;
    IF operation='PUBLISH' THEN
        SELECT d.document->'definition' INTO definition FROM ca_studio.object_document d
        WHERE d.object_type='DASHBOARD' AND d.object_id=p_id AND d.version=current_version;
        IF definition->>'version' IS DISTINCT FROM '2'
           OR NOT ca_studio.c1_native_dashboard_charts_visible(p_actor,definition,p_epoch,p_nonce) THEN
            RETURN denied;
        END IF;
    END IF;
    IF abs(extract(epoch FROM clock_timestamp())-p_epoch)>30 THEN RETURN denied; END IF;
    INSERT INTO ca_studio.access_request_nonce VALUES (p_nonce,to_timestamp(p_epoch+31)) ON CONFLICT DO NOTHING;
    IF NOT FOUND THEN RETURN denied; END IF;
    IF operation='PUBLISH' THEN
        INSERT INTO ca_studio.dashboard_publication(dashboard_id,version,name)
        VALUES (p_id,current_version,current_name)
        ON CONFLICT (dashboard_id) DO UPDATE SET version=excluded.version,name=excluded.name,published_at=now();
    ELSE
        DELETE FROM ca_studio.dashboard_publication WHERE dashboard_id=p_id;
        current_version := NULL;
    END IF;
    INSERT INTO ca_studio.change_audit(actor_user_id,action,object_type,object_id,result_code)
    VALUES (p_actor,'DASHBOARD_'||operation,'DASHBOARD',p_id,'OK');
    RETURN jsonb_build_object('success',true,'data',jsonb_build_object('published_version',current_version));
EXCEPTION WHEN data_exception THEN RETURN denied;
END
$publication$;
REVOKE ALL ON FUNCTION ca_studio.c1_native_dashboard_publication(uuid,uuid,bigint,uuid,text,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION ca_studio.c1_native_dashboard_publication(uuid,uuid,bigint,uuid,text,text) TO coreanalytics_app;
