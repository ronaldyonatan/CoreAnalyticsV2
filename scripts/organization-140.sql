\set ON_ERROR_STOP on
BEGIN;
SET LOCAL lock_timeout='5s';
SET LOCAL statement_timeout='30s';
SET LOCAL search_path=pg_catalog,pg_temp;
SELECT pg_advisory_xact_lock(hashtext('coreanalytics-organization-registry'));
DO $bootstrap$
DECLARE
  person uuid;
  tenant uuid;
  ns text;
  marker uuid;
BEGIN
  IF current_database()<>'coreanalytics' OR current_user IN ('coreanalytics_app','coreanalytics_pipeline_worker')
     OR NOT EXISTS(SELECT FROM ca_studio.native_release_migration WHERE release='1.4.0-132')
  THEN RAISE EXCEPTION 'Expected native 1.4.0'; END IF;
  SELECT user_id INTO STRICT person FROM ca_identity.user_account
    WHERE lower(username)='ronald' AND is_active AND NOT is_locked FOR SHARE;
  IF (SELECT count(DISTINCT m.menu_code) FROM ca_identity.user_group_member ug
      JOIN ca_identity.user_group g ON g.group_id=ug.group_id AND g.is_active AND g.group_code='ADMIN'
      JOIN ca_identity.group_menu_access gm ON gm.group_id=g.group_id AND gm.can_view
      JOIN ca_identity.menu m ON m.menu_id=gm.menu_id AND m.is_active
      WHERE ug.user_id=person AND (m.menu_code='USER_MANAGEMENT' OR (m.menu_code='GROUP_MANAGEMENT' AND gm.can_edit)))<>2
  THEN RAISE EXCEPTION 'Designated internal administrator is not eligible'; END IF;
  IF to_regnamespace('ca_saas') IS NULL THEN
    CREATE SCHEMA ca_saas;
    REVOKE ALL ON SCHEMA ca_saas FROM PUBLIC,coreanalytics_app,coreanalytics_pipeline_worker;
    CREATE TABLE ca_saas.organization (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(), slug text UNIQUE NOT NULL,
      name text NOT NULL, settings jsonb NOT NULL DEFAULT '{}', modules text[] NOT NULL DEFAULT '{}',
      logo text, created_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE TABLE ca_saas.tenant_registry (
      org_id uuid PRIMARY KEY REFERENCES ca_saas.organization(id),
      storage_mode text NOT NULL CHECK(storage_mode='shared_schema'),
      database_key text NOT NULL, database_name text NOT NULL,
      schema_name text UNIQUE NOT NULL CHECK(schema_name='ca_tenant_'||replace(org_id::text,'-','')),
      schema_version integer NOT NULL CHECK(schema_version>0), provisioned_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE TABLE ca_saas.native_onboarding (
      org_id uuid PRIMARY KEY REFERENCES ca_saas.organization(id),
      requested_domain text UNIQUE NOT NULL, status text NOT NULL CHECK(status='pending_owner')
    );
    CREATE TABLE ca_saas.native_internal_grant (
      org_id uuid REFERENCES ca_saas.organization(id), user_id uuid NOT NULL,
      granted_at timestamptz NOT NULL DEFAULT now(), revoked_at timestamptz,
      PRIMARY KEY(org_id,user_id)
    );
    REVOKE ALL ON ALL TABLES IN SCHEMA ca_saas FROM PUBLIC,coreanalytics_app,coreanalytics_pipeline_worker;
    INSERT INTO ca_saas.organization(slug,name)
      VALUES('nitrasanata-dharma','PT Nitrasanata Dharma Tbk') RETURNING id INTO tenant;
    ns:='ca_tenant_'||replace(tenant::text,'-','');
    EXECUTE format('CREATE SCHEMA %I',ns);
    EXECUTE format('REVOKE ALL ON SCHEMA %I FROM PUBLIC,coreanalytics_app,coreanalytics_pipeline_worker',ns);
    EXECUTE format('CREATE TABLE %I.tenant_info (org_id uuid PRIMARY KEY CHECK(org_id=%L::uuid),schema_version integer NOT NULL,created_at timestamptz NOT NULL DEFAULT now())',ns,tenant);
    EXECUTE format('REVOKE ALL ON ALL TABLES IN SCHEMA %I FROM PUBLIC,coreanalytics_app,coreanalytics_pipeline_worker',ns);
    EXECUTE format('INSERT INTO %I.tenant_info(org_id,schema_version) VALUES ($1,1)',ns) USING tenant;
    INSERT INTO ca_saas.tenant_registry(org_id,storage_mode,database_key,database_name,schema_name,schema_version)
      VALUES(tenant,'shared_schema','production-native',current_database(),ns,1);
    INSERT INTO ca_saas.native_onboarding VALUES(tenant,'jec.co.id','pending_owner');
    INSERT INTO ca_saas.native_internal_grant(org_id,user_id) VALUES(tenant,person);
  ELSE
    -- Replay only for this installation. Never re-grant revoked access or adopt a pre-existing tenant.
    IF NOT EXISTS(SELECT FROM pg_namespace WHERE nspname='ca_saas' AND nspowner=current_user::regrole)
       OR to_regclass('ca_saas.native_onboarding') IS NULL
    THEN RAISE EXCEPTION 'Unexpected organization registry'; END IF;
    SELECT o.id,t.schema_name INTO STRICT tenant,ns FROM ca_saas.organization o
      JOIN ca_saas.tenant_registry t ON t.org_id=o.id
      JOIN ca_saas.native_onboarding n ON n.org_id=o.id
      JOIN ca_saas.native_internal_grant g ON g.org_id=o.id
      WHERE o.slug='nitrasanata-dharma' AND o.name='PT Nitrasanata Dharma Tbk'
        AND t.database_key='production-native' AND t.database_name=current_database() AND t.schema_version=1
        AND n.requested_domain='jec.co.id' AND n.status='pending_owner'
        AND g.user_id=person AND g.revoked_at IS NULL;
  END IF;
  IF NOT EXISTS(SELECT FROM pg_namespace WHERE nspname=ns AND nspowner=current_user::regrole)
    OR has_schema_privilege('coreanalytics_app',ns,'USAGE')
    OR has_schema_privilege('coreanalytics_pipeline_worker',ns,'USAGE')
    OR has_schema_privilege('coreanalytics_app','ca_saas','CREATE')
    OR has_schema_privilege('coreanalytics_pipeline_worker','ca_saas','USAGE')
    OR EXISTS(SELECT FROM ca_saas.native_internal_grant WHERE org_id=tenant AND user_id<>person AND revoked_at IS NULL)
  THEN RAISE EXCEPTION 'Unexpected tenant access'; END IF;
  EXECUTE format('SELECT org_id FROM %I.tenant_info WHERE schema_version=1',ns) INTO STRICT marker;
  IF marker IS DISTINCT FROM tenant THEN RAISE EXCEPTION 'Tenant mismatch'; END IF;
END $bootstrap$;

CREATE OR REPLACE FUNCTION ca_saas.native_admin_organizations(actor uuid)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT coalesce(jsonb_agg(jsonb_build_object('name',o.name,'slug',o.slug,'created',o.created_at,
   'admin',u.username,'domain',n.requested_domain) ORDER BY o.name),'[]'::jsonb)
 FROM ca_saas.native_internal_grant a
 JOIN ca_identity.user_account u ON a.user_id=u.user_id AND u.is_active AND NOT u.is_locked
 JOIN ca_saas.organization o ON o.id=a.org_id
 JOIN ca_saas.native_onboarding n ON n.org_id=o.id AND n.status='pending_owner'
 JOIN ca_saas.tenant_registry t ON t.org_id=o.id AND t.database_name=current_database()
 WHERE session_user='coreanalytics_app' AND a.user_id=actor AND a.revoked_at IS NULL
   AND (SELECT count(DISTINCT m.menu_code) FROM ca_identity.user_group_member ug
        JOIN ca_identity.user_group g ON g.group_id=ug.group_id AND g.is_active AND g.group_code='ADMIN'
        JOIN ca_identity.group_menu_access gm ON gm.group_id=g.group_id AND gm.can_view
        JOIN ca_identity.menu m ON m.menu_id=gm.menu_id AND m.is_active
        WHERE ug.user_id=actor AND (m.menu_code='USER_MANAGEMENT' OR (m.menu_code='GROUP_MANAGEMENT' AND gm.can_edit)))=2
$$;
REVOKE ALL ON FUNCTION ca_saas.native_admin_organizations(uuid) FROM PUBLIC,coreanalytics_pipeline_worker;
GRANT USAGE ON SCHEMA ca_saas TO coreanalytics_app;
GRANT EXECUTE ON FUNCTION ca_saas.native_admin_organizations(uuid) TO coreanalytics_app;
COMMIT;
