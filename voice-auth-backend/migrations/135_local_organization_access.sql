-- Organization membership belongs to the identity service. Each tenant owns its ACL.
BEGIN;
SET LOCAL lock_timeout='5s';
SET LOCAL search_path=pg_catalog,pg_temp;
LOCK TABLE ca_saas.organization,ca_saas.tenant_registry IN SHARE ROW EXCLUSIVE MODE;
ALTER TABLE ca_saas.membership ADD COLUMN IF NOT EXISTS enabled boolean NOT NULL DEFAULT true
  CHECK (role <> 'Owner' OR enabled);
ALTER TABLE ca_saas.account ADD COLUMN IF NOT EXISTS last_org_id uuid
  REFERENCES ca_saas.organization ON DELETE SET NULL;
GRANT SELECT(enabled),REFERENCES(account_id,org_id) ON ca_saas.membership TO ca_local_provisioner;
GRANT SELECT(id,slug) ON ca_saas.organization TO ca_local_provisioner;
GRANT UPDATE(schema_version) ON ca_saas.tenant_registry TO ca_local_provisioner;

CREATE OR REPLACE FUNCTION ca_saas.install_local_access(p_org uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $fn$
DECLARE
  ns text;
  ver integer;
BEGIN
  SELECT schema_name,schema_version INTO ns,ver FROM ca_saas.tenant_registry
    WHERE org_id=p_org AND storage_mode='shared_schema' AND database_name=current_database();
  IF ns IS NULL OR NOT ca_saas.local_schema_ready(p_org) THEN
    RAISE EXCEPTION 'Unverified local tenant schema';
  END IF;
  IF ver>=2 THEN
    IF to_regclass(format('%I.access_group',ns)) IS NULL OR to_regclass(format('%I.group_member',ns)) IS NULL THEN
      RAISE EXCEPTION 'Missing tenant access tables';
    END IF;
    RETURN;
  END IF;
  EXECUTE format('CREATE TABLE %I.access_group (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    name text NOT NULL CHECK(length(btrim(name)) BETWEEN 1 AND 80),
    routes text[] NOT NULL,
    revision int NOT NULL DEFAULT 1
  )',ns);
  EXECUTE format('CREATE UNIQUE INDEX access_group_name ON %I.access_group(lower(btrim(name)))',ns);
  EXECUTE format('CREATE TABLE %1$I.group_member (
    group_id uuid REFERENCES %1$I.access_group ON DELETE CASCADE,
    account_id uuid NOT NULL,
    org_id uuid NOT NULL DEFAULT %2$L::uuid CHECK(org_id=%2$L::uuid),
    PRIMARY KEY(group_id,account_id),
    FOREIGN KEY(account_id,org_id) REFERENCES ca_saas.membership(account_id,org_id) ON DELETE CASCADE
  )',ns,p_org);
  EXECUTE format('CREATE INDEX member_groups ON %I.group_member(account_id)',ns);
  EXECUTE format('UPDATE %I.tenant_info SET schema_version=2 WHERE org_id=$1',ns) USING p_org;
  UPDATE ca_saas.tenant_registry SET schema_version=2 WHERE org_id=p_org;
END
$fn$;
ALTER FUNCTION ca_saas.install_local_access(uuid) OWNER TO ca_local_provisioner;
REVOKE ALL ON FUNCTION ca_saas.install_local_access(uuid) FROM PUBLIC,coreanalytics_app,coreanalytics_pipeline_worker;

CREATE OR REPLACE FUNCTION ca_saas.on_local_registry_insert()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $fn$
BEGIN
  IF NEW.storage_mode='shared_schema' THEN PERFORM ca_saas.install_local_access(NEW.org_id); END IF;
  RETURN NEW;
END
$fn$;
ALTER FUNCTION ca_saas.on_local_registry_insert() OWNER TO ca_local_provisioner;
REVOKE ALL ON FUNCTION ca_saas.on_local_registry_insert() FROM PUBLIC,coreanalytics_app,coreanalytics_pipeline_worker;
CREATE OR REPLACE TRIGGER install_local_access AFTER INSERT ON ca_saas.tenant_registry
  FOR EACH ROW EXECUTE FUNCTION ca_saas.on_local_registry_insert();
SELECT ca_saas.install_local_access(org_id) FROM ca_saas.tenant_registry WHERE storage_mode='shared_schema';

-- The schema always comes from the active session. Slug is a stale-window guard only.
CREATE OR REPLACE FUNCTION ca_saas.local_group_access(
  p_session bytea,p_slug text,p_action text DEFAULT 'read',p_id uuid DEFAULT NULL,
  p_revision integer DEFAULT NULL,p_name text DEFAULT NULL,p_routes text[] DEFAULT NULL,
  p_members uuid[] DEFAULT NULL
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $fn$
DECLARE
  ns text;
  org uuid;
  actor uuid;
  manage boolean;
  changed uuid;
  result jsonb;
BEGIN
  SELECT r.schema_name,m.org_id,m.account_id,m.role IN ('Owner','Admin') INTO ns,org,actor,manage
    FROM ca_saas.login_session s
    JOIN ca_saas.membership m ON m.account_id=s.account_id AND m.org_id=s.org_id AND m.enabled
    JOIN ca_saas.organization o ON o.id=m.org_id AND o.slug=p_slug
    JOIN ca_saas.tenant_registry r ON r.org_id=m.org_id AND r.storage_mode='shared_schema' AND r.schema_version>=2
    WHERE s.digest=p_session AND s.expires_at>now();
  IF ns IS NULL OR NOT ca_saas.local_schema_ready(org) THEN
    RAISE EXCEPTION 'No active tenant' USING ERRCODE='42501';
  END IF;
  IF NOT manage THEN
    IF p_action IS DISTINCT FROM 'read' THEN RAISE EXCEPTION 'Denied' USING ERRCODE='42501'; END IF;
    EXECUTE format('SELECT coalesce(jsonb_agg(DISTINCT route),''[]''::jsonb)
        FROM %1$I.access_group g JOIN %1$I.group_member m ON g.id=m.group_id,
        unnest(g.routes) route WHERE m.account_id=$1',ns) INTO result USING actor;
    RETURN jsonb_build_object('grants',result);
  END IF;
  IF p_action='save' THEN
    IF p_members IS NULL OR EXISTS (
      SELECT FROM unnest(p_members) u(id) WHERE NOT EXISTS (
        SELECT FROM ca_saas.membership m WHERE m.org_id=org AND m.account_id=u.id
      )
    ) THEN RAISE EXCEPTION 'Member not found' USING ERRCODE='42501'; END IF;
    IF p_id IS NULL THEN
      EXECUTE format('INSERT INTO %I.access_group(name,routes) VALUES ($1,$2) RETURNING id',ns)
        INTO changed USING p_name,p_routes;
    ELSE
      EXECUTE format('UPDATE %I.access_group SET name=$1,routes=$2,revision=revision+1
        WHERE id=$3 AND revision=$4 RETURNING id',ns) INTO changed USING p_name,p_routes,p_id,p_revision;
    END IF;
    IF changed IS NOT NULL THEN
      EXECUTE format('DELETE FROM %I.group_member WHERE group_id=$1',ns) USING changed;
      EXECUTE format('INSERT INTO %I.group_member(group_id,account_id) SELECT $1,unnest($2)',ns)
        USING changed,p_members;
    END IF;
  ELSIF p_action='delete' THEN
    EXECUTE format('DELETE FROM %I.access_group WHERE id=$1 AND revision=$2 RETURNING id',ns)
      INTO changed USING p_id,p_revision;
  ELSIF p_action='read' THEN
    EXECUTE format('SELECT coalesce(jsonb_agg(jsonb_build_object(
      ''id'',g.id,''name'',g.name,''routes'',g.routes,''revision'',g.revision,
      ''members'',ARRAY(SELECT account_id FROM %1$I.group_member WHERE group_id=g.id ORDER BY account_id))
      ORDER BY lower(g.name)),''[]''::jsonb) FROM %1$I.access_group g',ns) INTO result;
    RETURN jsonb_build_object('groups',result);
  END IF;
  RETURN jsonb_build_object('updated',changed IS NOT NULL);
END
$fn$;
ALTER FUNCTION ca_saas.local_group_access(bytea,text,text,uuid,integer,text,text[],uuid[]) OWNER TO ca_local_provisioner;
REVOKE ALL ON FUNCTION ca_saas.local_group_access(bytea,text,text,uuid,integer,text,text[],uuid[]) FROM PUBLIC,coreanalytics_pipeline_worker;
GRANT EXECUTE ON FUNCTION ca_saas.local_group_access(bytea,text,text,uuid,integer,text,text[],uuid[]) TO coreanalytics_app;
COMMIT;
