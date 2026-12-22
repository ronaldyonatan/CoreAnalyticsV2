-- Local Docker only. Run after 133 as the container database administrator.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = pg_catalog, pg_temp;
-- Serialize backfill with registration, including concurrent migration retries.
LOCK TABLE ca_saas.organization IN SHARE ROW EXCLUSIVE MODE;

DO $guard$
BEGIN
  IF current_database() <> 'coreanalytics' THEN
    RAISE EXCEPTION 'Unexpected local database';
  END IF;
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname='ca_local_provisioner') THEN
    CREATE ROLE ca_local_provisioner NOLOGIN NOINHERIT;
  END IF;
  IF EXISTS (SELECT FROM pg_roles WHERE rolname='ca_local_provisioner'
             AND (rolcanlogin OR rolsuper OR rolcreaterole OR rolcreatedb OR rolbypassrls))
     OR EXISTS (SELECT FROM pg_auth_members WHERE roleid='ca_local_provisioner'::regrole
                                                OR member='ca_local_provisioner'::regrole) THEN
    RAISE EXCEPTION 'Unexpected tenant provisioner privileges';
  END IF;
END
$guard$;

-- The application role must never receive database-wide CREATE or registry writes.
GRANT CREATE ON DATABASE coreanalytics TO ca_local_provisioner;
GRANT USAGE ON SCHEMA ca_saas TO ca_local_provisioner;
CREATE TABLE IF NOT EXISTS ca_saas.tenant_registry (
  org_id uuid PRIMARY KEY REFERENCES ca_saas.organization(id) ON DELETE RESTRICT,
  storage_mode text NOT NULL CHECK (storage_mode IN ('shared_schema','dedicated_database')),
  database_key text NOT NULL CHECK (database_key ~ '^[a-z0-9_-]{1,64}$'),
  database_name text NOT NULL CHECK (length(database_name) BETWEEN 1 AND 63),
  schema_name text NOT NULL CHECK (schema_name = 'ca_tenant_' || replace(org_id::text,'-','')),
  schema_version integer NOT NULL CHECK (schema_version > 0),
  provisioned_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (database_key, schema_name),
  CHECK ((storage_mode='shared_schema') = (database_key='local-shared'))
);
CREATE UNIQUE INDEX IF NOT EXISTS dedicated_tenant_target
  ON ca_saas.tenant_registry(database_key) WHERE storage_mode='dedicated_database';
REVOKE ALL ON ca_saas.tenant_registry FROM PUBLIC,coreanalytics_app,coreanalytics_pipeline_worker;
GRANT SELECT,INSERT ON ca_saas.tenant_registry TO ca_local_provisioner;
GRANT SELECT (account_id,org_id,digest,expires_at) ON ca_saas.login_session TO ca_local_provisioner;
GRANT SELECT (account_id,org_id,role) ON ca_saas.membership TO ca_local_provisioner;

-- Private initializer for both new organizations and pre-existing Stage 2 rows.
-- Never attach a pre-existing schema or accept a client-supplied identifier.
CREATE OR REPLACE FUNCTION ca_saas.init_local_schema(p_org uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $fn$
DECLARE
  ns constant text := 'ca_tenant_' || replace(p_org::text,'-','');
BEGIN
  EXECUTE format('CREATE SCHEMA %I',ns);
  EXECUTE format('REVOKE ALL ON SCHEMA %I FROM PUBLIC,coreanalytics_app,coreanalytics_pipeline_worker',ns);
  EXECUTE format('CREATE TABLE %I.tenant_info (
      org_id uuid PRIMARY KEY CHECK (org_id = %L::uuid),
      schema_version integer NOT NULL CHECK(schema_version > 0),
      created_at timestamptz NOT NULL DEFAULT now()
    )',ns,p_org);
  EXECUTE format('INSERT INTO %I.tenant_info(org_id,schema_version) VALUES ($1,1)',ns) USING p_org;
  INSERT INTO ca_saas.tenant_registry(org_id,storage_mode,database_key,database_name,schema_name,schema_version)
  VALUES (p_org,'shared_schema','local-shared',current_database(),ns,1);
END
$fn$;
ALTER FUNCTION ca_saas.init_local_schema(uuid) OWNER TO ca_local_provisioner;
REVOKE ALL ON FUNCTION ca_saas.init_local_schema(uuid) FROM PUBLIC,coreanalytics_app,coreanalytics_pipeline_worker;

CREATE OR REPLACE FUNCTION ca_saas.on_organization_insert()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $fn$
BEGIN
  PERFORM ca_saas.init_local_schema(NEW.id);
  RETURN NEW;
END
$fn$;
ALTER FUNCTION ca_saas.on_organization_insert() OWNER TO ca_local_provisioner;
REVOKE ALL ON FUNCTION ca_saas.on_organization_insert() FROM PUBLIC,coreanalytics_app,coreanalytics_pipeline_worker;
CREATE OR REPLACE TRIGGER provision_local_organization AFTER INSERT ON ca_saas.organization
  FOR EACH ROW EXECUTE FUNCTION ca_saas.on_organization_insert();

SELECT ca_saas.init_local_schema(o.id) FROM ca_saas.organization o
WHERE NOT EXISTS (SELECT FROM ca_saas.tenant_registry r WHERE r.org_id=o.id);

-- Never silently rebuild missing data on migration replay.
CREATE OR REPLACE FUNCTION ca_saas.local_schema_ready(p_org uuid)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $fn$
DECLARE
  target ca_saas.tenant_registry%ROWTYPE;
  matches boolean;
BEGIN
  SELECT * INTO target FROM ca_saas.tenant_registry
    WHERE org_id=p_org AND storage_mode='shared_schema' AND database_name=current_database();
  IF NOT FOUND OR NOT EXISTS (
    SELECT FROM pg_namespace n JOIN pg_class c ON c.relnamespace=n.oid
    WHERE n.nspname=target.schema_name AND n.nspowner=current_user::regrole
      AND c.relname='tenant_info' AND c.relkind='r' AND c.relowner=n.nspowner
  ) THEN
    RETURN false;
  END IF;
  EXECUTE format('SELECT EXISTS (SELECT FROM %I.tenant_info WHERE org_id=$1 AND schema_version=$2)',
                 target.schema_name) INTO matches USING p_org,target.schema_version;
  RETURN matches;
END
$fn$;
ALTER FUNCTION ca_saas.local_schema_ready(uuid) OWNER TO ca_local_provisioner;
REVOKE ALL ON FUNCTION ca_saas.local_schema_ready(uuid) FROM PUBLIC,coreanalytics_app,coreanalytics_pipeline_worker;

DO $validate$
BEGIN
  IF EXISTS (SELECT FROM ca_saas.tenant_registry r WHERE r.storage_mode='shared_schema'
             AND NOT ca_saas.local_schema_ready(r.org_id)) THEN
    RAISE EXCEPTION 'Local tenant registry does not match existing schemas';
  END IF;
END
$validate$;

-- Expose only the current verified owner's route. No host or credentials in the response.
CREATE OR REPLACE FUNCTION ca_saas.owner_storage(p_session bytea)
RETURNS jsonb LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $fn$
  SELECT jsonb_build_object('mode',r.storage_mode,'database',r.database_name,
                           'schema',r.schema_name,'version',r.schema_version,
                           'ready',ca_saas.local_schema_ready(r.org_id))
  FROM ca_saas.login_session s
  JOIN ca_saas.membership m ON m.org_id=s.org_id AND m.account_id=s.account_id AND m.role='Owner'
  JOIN ca_saas.tenant_registry r ON r.org_id=m.org_id
  WHERE s.digest=p_session AND s.expires_at>now()
$fn$;
ALTER FUNCTION ca_saas.owner_storage(bytea) OWNER TO ca_local_provisioner;
REVOKE ALL ON FUNCTION ca_saas.owner_storage(bytea) FROM PUBLIC,coreanalytics_pipeline_worker;
GRANT EXECUTE ON FUNCTION ca_saas.owner_storage(bytea) TO coreanalytics_app;
COMMIT;
