-- C1 Data Studio: isolated READ-ONLY native shadow catalog preview.
-- Apply ONLY through scripts/c1_studio_final_native_one_pass.py, after full verified backup.
-- PostgreSQL MAIN (coreanalytics). No existing tables changed. No BEAM cutover.
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';
CREATE EXTENSION IF NOT EXISTS pgcrypto WITH SCHEMA public;
CREATE SCHEMA ca_studio_preview AUTHORIZATION postgres;
REVOKE ALL ON SCHEMA ca_studio_preview FROM PUBLIC;
CREATE TABLE ca_studio_preview.signing_secret (
  singleton smallint PRIMARY KEY CHECK (singleton = 1),
  secret bytea NOT NULL CHECK (length(secret) = 32),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE TABLE ca_studio_preview.install_meta (
  singleton smallint PRIMARY KEY CHECK (singleton = 1),
  package_sha256 char(64) NOT NULL,
  installed_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
REVOKE ALL ON ALL TABLES IN SCHEMA ca_studio_preview FROM PUBLIC, coreanalytics_app;

CREATE FUNCTION ca_studio.c1_native_preview_read(
  p_actor uuid, p_kind text, p_object_id uuid,
  p_epoch bigint, p_nonce uuid, p_signature text
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $c1$
DECLARE
  v_secret bytea;
  v_signature text;
  v_admin boolean;
  v_data jsonb;
  v_allowed boolean;
  v_total bigint;
BEGIN
  -- This function NEVER writes anything and is only a metadata preview.
  IF current_database() <> 'coreanalytics' OR session_user <> 'coreanalytics_app' THEN
    RETURN jsonb_build_object('success',false,'code','PREVIEW_FORBIDDEN');
  END IF;
  IF p_actor IS NULL OR p_nonce IS NULL OR
     p_kind NOT IN ('CONNECTION','DATASET','PIPELINE','CHART','SCHEDULE','DASHBOARD') OR
     p_epoch NOT BETWEEN (extract(epoch from clock_timestamp())::bigint - 30)
                             AND (extract(epoch from clock_timestamp())::bigint + 30) OR
     p_signature IS NULL OR p_signature !~ '^[a-f0-9]{64}$' THEN
    RETURN jsonb_build_object('success',false,'code','PREVIEW_FORBIDDEN');
  END IF;
  SELECT secret INTO v_secret FROM ca_studio_preview.signing_secret WHERE singleton = 1;
  IF v_secret IS NULL THEN
    RETURN jsonb_build_object('success',false,'code','PREVIEW_NOT_READY');
  END IF;
  v_signature := encode(public.hmac(
      convert_to(p_actor::text||'|'||p_kind||'|'||coalesce(p_object_id::text,'*')||'|'||
                 p_epoch::text||'|'||p_nonce::text,'UTF8'), v_secret, 'sha256'),'hex');
  IF v_signature <> p_signature THEN
    RETURN jsonb_build_object('success',false,'code','PREVIEW_FORBIDDEN');
  END IF;

  SELECT EXISTS (
    SELECT 1 FROM ca_identity.user_account u
    WHERE u.user_id=p_actor AND u.is_active AND NOT u.is_locked
  ) AND EXISTS (
    SELECT 1 FROM ca_identity.user_group_member m
    JOIN ca_identity.user_group g ON g.group_id=m.group_id AND g.is_active
    JOIN ca_identity.group_menu_access ga ON ga.group_id=g.group_id AND ga.can_view
    JOIN ca_identity.menu mn ON mn.menu_id=ga.menu_id AND mn.is_active
    WHERE m.user_id=p_actor AND mn.menu_code='DATA_STUDIO'
  ) INTO v_allowed;
  IF NOT v_allowed THEN
    RETURN jsonb_build_object('success',false,'code','PREVIEW_FORBIDDEN');
  END IF;
  SELECT EXISTS (
    SELECT 1 FROM ca_identity.user_group_member m
    JOIN ca_identity.user_group g ON g.group_id=m.group_id AND g.is_active
    JOIN ca_studio.object_admin_group ag ON ag.group_id=g.group_id
    WHERE m.user_id=p_actor
  ) INTO v_admin;

  WITH visible AS (
    SELECT c.object_type,c.object_id,c.object_name,c.object_status,c.current_version,
           o.owner_user_id,
           CASE WHEN o.owner_user_id=p_actor THEN 'OWNER'
                WHEN v_admin THEN 'ADMIN'
                WHEN EXISTS (
                    SELECT 1 FROM ca_studio.object_share s
                    WHERE s.object_type=c.object_type AND s.object_id=c.object_id
                      AND s.access_role='EDITOR'
                      AND ( (s.principal_type='USER' AND s.principal_id=p_actor)
                      OR (s.principal_type='GROUP' AND EXISTS (
                        SELECT 1 FROM ca_identity.user_group_member m
                        JOIN ca_identity.user_group g ON g.group_id=m.group_id AND g.is_active
                        WHERE m.user_id=p_actor AND m.group_id=s.principal_id)) )) THEN 'EDITOR'
                WHEN EXISTS (
                    SELECT 1 FROM ca_studio.object_share s
                    WHERE s.object_type=c.object_type AND s.object_id=c.object_id
                      AND s.access_role='VIEWER'
                      AND ( (s.principal_type='USER' AND s.principal_id=p_actor)
                      OR (s.principal_type='GROUP' AND EXISTS (
                        SELECT 1 FROM ca_identity.user_group_member m
                        JOIN ca_identity.user_group g ON g.group_id=m.group_id AND g.is_active
                        WHERE m.user_id=p_actor AND m.group_id=s.principal_id)) )) THEN 'VIEWER'
           END AS effective_role
    FROM ca_studio.object_catalog c
    JOIN ca_studio.object_owner o ON o.object_type=c.object_type AND o.object_id=c.object_id
    WHERE c.object_type=p_kind AND (p_object_id IS NULL OR c.object_id=p_object_id)
  ), granted AS (
    SELECT v.* FROM visible v WHERE v.effective_role IS NOT NULL
  ), bounded AS (
    SELECT g.*, d.version AS stored_document_version,
           d.document->>'definition_state' AS definition_state,
           (d.document->>'source_version')::integer AS source_version
    FROM granted g
    LEFT JOIN LATERAL (
      SELECT version,document FROM ca_studio.object_document d
      WHERE d.object_type=g.object_type AND d.object_id=g.object_id
      ORDER BY d.version DESC LIMIT 1
    ) d ON true
    ORDER BY g.object_name,g.object_id LIMIT 500
  )
  SELECT count(*)::bigint, coalesce(jsonb_agg(jsonb_build_object(
    'object_type',object_type, 'object_id',object_id::text,
    'object_name',object_name, 'object_status',object_status,
    'catalog_version',current_version, 'source_version',source_version,
    'stored_document_version',stored_document_version,
    'definition_state',definition_state, 'owner_user_id',owner_user_id::text,
    'effective_role',effective_role,
    'executable',false, 'preview_only',true
   ) ORDER BY object_name,object_id),'[]'::jsonb)
    INTO v_total,v_data FROM bounded;
  RETURN jsonb_build_object('success',true,'data',v_data,'count',v_total,
       'preview_only',true,'provider','postgres-shadow','write_enabled',false);
END
$c1$;

REVOKE ALL ON FUNCTION ca_studio.c1_native_preview_read(uuid,text,uuid,bigint,uuid,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION ca_studio.c1_native_preview_read(uuid,text,uuid,bigint,uuid,text) TO coreanalytics_app;
-- No SELECT, DML, or schema privileges on ca_studio_preview for the app role.
