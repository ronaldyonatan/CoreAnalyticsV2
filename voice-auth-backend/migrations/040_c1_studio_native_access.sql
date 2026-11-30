-- Install in one transaction after checking MAIN and verifying its backup.
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';

CREATE TABLE ca_studio.access_request_nonce (
    nonce uuid PRIMARY KEY,
    expires_at timestamptz NOT NULL
);
REVOKE ALL ON ca_studio.access_request_nonce FROM PUBLIC, coreanalytics_app;

CREATE FUNCTION ca_studio.c1_native_change_access(
    p_actor uuid, p_kind text, p_id uuid, p_epoch bigint, p_nonce uuid,
    p_command text, p_signature text
) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $gateway$
DECLARE
    v_key bytea;
    v_context text;
    v_command jsonb;
    v_action text;
    v_principal text;
    v_target uuid;
    v_role text;
    v_preview jsonb;
    v_owner uuid;
    v_admin boolean;
    v_now timestamptz := clock_timestamp();
BEGIN
    IF current_database() <> 'coreanalytics' OR session_user <> 'coreanalytics_app'
       OR p_actor IS NULL OR p_id IS NULL OR p_nonce IS NULL
       OR p_epoch IS NULL OR abs(extract(epoch FROM v_now) - p_epoch) > 30
       OR p_kind IS NULL OR p_kind NOT IN ('CONNECTION','DATASET','PIPELINE','CHART','SCHEDULE','DASHBOARD')
       OR p_command IS NULL OR octet_length(p_command) > 1024
       OR p_signature IS NULL OR p_signature !~ '^[a-f0-9]{64}$' THEN
        RETURN false;
    END IF;
    SELECT secret INTO v_key FROM ca_studio_preview.signing_secret WHERE singleton = 1;
    v_context := p_actor::text || '|' || p_kind || '|' || p_id::text || '|' ||
                 p_epoch::text || '|' || p_nonce::text;
    IF v_key IS NULL OR encode(public.hmac(
        convert_to('studio-access-v1|' || v_context || '|' || p_command, 'UTF8'),
        v_key, 'sha256'), 'hex') <> p_signature THEN
        RETURN false;
    END IF;

    v_command := p_command::jsonb;
    v_action := v_command->>'action';
    v_principal := v_command->>'principal_type';
    v_target := (v_command->>'principal_id')::uuid;
    v_role := v_command->>'access_role';
    IF v_action IS NULL OR v_action NOT IN ('SHARE','REVOKE','TRANSFER')
       OR v_principal IS NULL OR v_principal NOT IN ('USER','GROUP')
       OR v_target IS NULL
       OR (v_action = 'SHARE' AND (v_role IS NULL OR v_role NOT IN ('VIEWER','EDITOR')))
       OR (v_action = 'TRANSFER' AND v_principal <> 'USER') THEN
        RETURN false;
    END IF;

    -- Serialize changes to the same object and check ownership after acquiring the lock.
    SELECT owner_user_id INTO v_owner FROM ca_studio.object_owner
      WHERE object_type=p_kind AND object_id=p_id FOR UPDATE;
    IF NOT FOUND THEN
        RETURN false;
    END IF;
    v_preview := ca_studio.c1_native_preview_read(p_actor, p_kind, p_id, p_epoch, p_nonce,
        encode(public.hmac(convert_to(v_context, 'UTF8'), v_key, 'sha256'), 'hex'));
    IF (v_preview->>'success') IS DISTINCT FROM 'true' THEN
        RETURN false;
    END IF;
    SELECT EXISTS (
        SELECT 1 FROM ca_identity.user_group_member m
        JOIN ca_identity.user_group g ON g.group_id=m.group_id AND g.is_active
        JOIN ca_studio.object_admin_group ag ON ag.group_id=g.group_id
        WHERE m.user_id=p_actor
    ) INTO v_admin;
    IF (v_action = 'TRANSFER' AND NOT v_admin)
       OR (NOT v_admin AND v_owner IS DISTINCT FROM p_actor) THEN
        RETURN false;
    END IF;
    IF v_action <> 'REVOKE' AND NOT (
        (v_principal = 'USER' AND EXISTS (
            SELECT 1 FROM ca_identity.user_account
            WHERE user_id=v_target AND is_active AND NOT is_locked))
        OR (v_principal = 'GROUP' AND EXISTS (
            SELECT 1 FROM ca_identity.user_group WHERE group_id=v_target AND is_active))
    ) THEN
        RETURN false;
    END IF;

    v_now := clock_timestamp();
    IF abs(extract(epoch FROM v_now) - p_epoch) > 30 THEN
        RETURN false;
    END IF;
    INSERT INTO ca_studio.access_request_nonce VALUES (p_nonce, to_timestamp(p_epoch + 31))
      ON CONFLICT DO NOTHING;
    IF NOT FOUND THEN
        RETURN false;
    END IF;
    DELETE FROM ca_studio.access_request_nonce
    WHERE nonce IN (
        SELECT nonce FROM ca_studio.access_request_nonce
        WHERE expires_at < v_now ORDER BY expires_at
        LIMIT 100 FOR UPDATE SKIP LOCKED
    );

    CASE v_action
    WHEN 'SHARE' THEN
        INSERT INTO ca_studio.object_share
            (object_type,object_id,principal_type,principal_id,access_role,granted_by)
        VALUES (p_kind,p_id,v_principal,v_target,v_role,p_actor)
        ON CONFLICT (object_type,object_id,principal_type,principal_id) DO UPDATE
          SET access_role=excluded.access_role, granted_by=excluded.granted_by, granted_at=now();
    WHEN 'REVOKE' THEN
        DELETE FROM ca_studio.object_share WHERE object_type=p_kind AND object_id=p_id
          AND principal_type=v_principal AND principal_id=v_target;
    WHEN 'TRANSFER' THEN
        UPDATE ca_studio.object_owner SET owner_user_id=v_target, owner_since=now()
          WHERE object_type=p_kind AND object_id=p_id AND owner_user_id<>v_target;
    END CASE;
    INSERT INTO ca_studio.change_audit (actor_user_id, action, object_type, object_id, result_code)
    VALUES (p_actor, v_action, p_kind, p_id, 'OK');
    RETURN true;
END
$gateway$;

REVOKE ALL ON FUNCTION ca_studio.c1_native_change_access(uuid,text,uuid,bigint,uuid,text,text)
  FROM PUBLIC;
GRANT EXECUTE ON FUNCTION ca_studio.c1_native_change_access(uuid,text,uuid,bigint,uuid,text,text)
  TO coreanalytics_app;

CREATE FUNCTION ca_studio.c1_native_object_history(
    p_actor uuid, p_kind text, p_id uuid, p_epoch bigint, p_nonce uuid, p_signature text
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $history$
DECLARE
    v_preview jsonb;
    v_role text;
    v_versions jsonb;
    v_jobs jsonb;
    v_audit jsonb;
BEGIN
    IF p_id IS NULL OR p_epoch IS NULL THEN
        RETURN NULL;
    END IF;
    v_preview := ca_studio.c1_native_preview_read(p_actor,p_kind,p_id,p_epoch,p_nonce,p_signature);
    v_role := v_preview #>> '{data,0,effective_role}';
    IF v_role IS NULL THEN
        RETURN NULL;
    END IF;
    SELECT coalesce(jsonb_agg(to_jsonb(d) ORDER BY version DESC),'[]'::jsonb)
    INTO v_versions
    FROM (
        SELECT version, document->>'definition_state' AS definition_state, created_at
        FROM ca_studio.object_document WHERE object_type=p_kind AND object_id=p_id
        ORDER BY version DESC LIMIT 100
    ) d;
    IF v_role IN ('OWNER','ADMIN') THEN
        SELECT coalesce(jsonb_agg(to_jsonb(j) ORDER BY submitted_at DESC, run_id DESC),'[]'::jsonb)
        INTO v_jobs
        FROM (
            SELECT run_id,run_status,submitted_at,started_at,finished_at
            FROM ca_studio.job_run WHERE object_type=p_kind AND object_id=p_id
            ORDER BY submitted_at DESC, run_id DESC LIMIT 100
        ) j;
        SELECT coalesce(jsonb_agg(to_jsonb(a) ORDER BY audit_id DESC),'[]'::jsonb)
        INTO v_audit
        FROM (
            SELECT audit_id,actor_user_id,action,recorded_at,result_code
            FROM ca_studio.change_audit WHERE object_type=p_kind AND object_id=p_id
            ORDER BY audit_id DESC LIMIT 100
        ) a;
    END IF;
    RETURN jsonb_strip_nulls(jsonb_build_object('versions',v_versions,'jobs',v_jobs,'audit',v_audit));
END
$history$;

REVOKE ALL ON FUNCTION ca_studio.c1_native_object_history(uuid,text,uuid,bigint,uuid,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION ca_studio.c1_native_object_history(uuid,text,uuid,bigint,uuid,text) TO coreanalytics_app;
