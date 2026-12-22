-- Local organization service only. Runtime roles have no direct tenant schema grants.
BEGIN;
SET LOCAL lock_timeout='5s';
SET LOCAL search_path=pg_catalog,pg_temp;
LOCK TABLE ca_saas.organization,ca_saas.tenant_registry IN SHARE ROW EXCLUSIVE MODE;
GRANT SELECT(modules) ON ca_saas.organization TO ca_local_provisioner;

CREATE OR REPLACE FUNCTION ca_saas.install_local_studio(p_org uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $fn$
DECLARE
  ns text;
  ver integer;
BEGIN
  SELECT schema_name,schema_version INTO ns,ver FROM ca_saas.tenant_registry
    WHERE org_id=p_org AND storage_mode='shared_schema' AND database_name=current_database();
  IF ns IS NULL OR ver<2 OR NOT ca_saas.local_schema_ready(p_org) THEN
    RAISE EXCEPTION 'Unverified local tenant schema';
  END IF;
  IF ver>=3 THEN
    IF to_regclass(format('%I.studio_asset',ns)) IS NULL OR to_regclass(format('%I.studio_snapshot',ns)) IS NULL THEN
      RAISE EXCEPTION 'Missing tenant catalog';
    END IF;
    RETURN;
  END IF;
  EXECUTE format($ddl$
    CREATE TABLE %1$I.studio_asset (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      kind text NOT NULL CHECK(kind IN ('connection','dataset','pipeline')),
      name text NOT NULL CHECK(length(btrim(name)) BETWEEN 1 AND 80),
      parent uuid REFERENCES %1$I.studio_asset,
      config jsonb NOT NULL,
      credential text,
      creator uuid NOT NULL,
      created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
      CHECK((kind='connection')=(parent IS NULL)),
      CHECK(kind='connection' OR credential IS NULL)
    );
    CREATE UNIQUE INDEX studio_names ON %1$I.studio_asset(kind,lower(btrim(name)));
    CREATE TABLE %1$I.studio_snapshot (
      id uuid PRIMARY KEY,
      asset uuid NOT NULL REFERENCES %1$I.studio_asset,
      revision integer NOT NULL CHECK(revision>0),
      source_snapshot uuid REFERENCES %1$I.studio_snapshot,
      row_count integer NOT NULL CHECK(row_count>0),
      bytes bigint NOT NULL CHECK(bytes>0),
      fields jsonb NOT NULL,
      actor uuid NOT NULL,
      created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
      UNIQUE(asset,revision)
    )
  $ddl$,ns);
  EXECUTE format('UPDATE %I.tenant_info SET schema_version=3 WHERE org_id=$1',ns) USING p_org;
  UPDATE ca_saas.tenant_registry SET schema_version=3 WHERE org_id=p_org;
END
$fn$;
ALTER FUNCTION ca_saas.install_local_studio(uuid) OWNER TO ca_local_provisioner;
REVOKE ALL ON FUNCTION ca_saas.install_local_studio(uuid) FROM PUBLIC,coreanalytics_app,coreanalytics_pipeline_worker;

CREATE OR REPLACE FUNCTION ca_saas.on_local_studio_insert()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $fn$
BEGIN
  IF NEW.storage_mode='shared_schema' THEN PERFORM ca_saas.install_local_studio(NEW.org_id); END IF;
  RETURN NEW;
END
$fn$;
ALTER FUNCTION ca_saas.on_local_studio_insert() OWNER TO ca_local_provisioner;
REVOKE ALL ON FUNCTION ca_saas.on_local_studio_insert() FROM PUBLIC,coreanalytics_app,coreanalytics_pipeline_worker;
-- PostgreSQL runs install_local_access first (trigger name order).
CREATE OR REPLACE TRIGGER install_local_studio AFTER INSERT ON ca_saas.tenant_registry
  FOR EACH ROW EXECUTE FUNCTION ca_saas.on_local_studio_insert();
SELECT ca_saas.install_local_studio(org_id) FROM ca_saas.tenant_registry WHERE storage_mode='shared_schema';

CREATE OR REPLACE FUNCTION ca_saas.local_studio(token bytea,slug_guard text,op text,args jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $fn$
DECLARE
  ns text;
  who uuid;
  tenant uuid;
  allowed text[];
  routes jsonb;
  k text := args->>'kind';
  obj uuid := (args->>'id')::uuid;
  parent_id uuid := (args->>'parent')::uuid;
  parent_kind text;
  prev integer;
  source_id uuid;
  result jsonb;
BEGIN
  SELECT r.schema_name,m.account_id,m.org_id INTO ns,who,tenant
    FROM ca_saas.login_session s
    JOIN ca_saas.membership m ON m.account_id=s.account_id AND m.org_id=s.org_id AND m.enabled
    JOIN ca_saas.organization o ON o.id=m.org_id AND o.slug=slug_guard AND 'Data Studio'=ANY(o.modules)
    JOIN ca_saas.tenant_registry r ON r.org_id=m.org_id AND r.storage_mode='shared_schema' AND r.schema_version>=3
    WHERE s.digest=token AND s.expires_at>now();
  IF ns IS NULL THEN RAISE insufficient_privilege; END IF;
  routes := ca_saas.local_group_access(token,slug_guard)->'grants';
  SELECT array_agg(kind) INTO allowed FROM (VALUES ('connection','Connections'),('dataset','Datasets'),
      ('pipeline','ETL & Pipelines')) AS menus(kind,route) WHERE routes IS NULL OR routes ? route;
  IF allowed IS NULL THEN RAISE insufficient_privilege; END IF;
  IF op='list' THEN
    EXECUTE format($q$
      SELECT coalesce(jsonb_agg((to_jsonb(a)-'credential'-'creator') ||
        jsonb_build_object('latest',v.snapshot,'bytes',v.total) ORDER BY a.created_at DESC),'[]'::jsonb)
      FROM %1$I.studio_asset a CROSS JOIN LATERAL (
        SELECT (SELECT to_jsonb(s)-'actor' FROM %1$I.studio_snapshot s WHERE s.asset=a.id
          ORDER BY revision DESC LIMIT 1) snapshot,
          coalesce(sum(bytes),0) total FROM %1$I.studio_snapshot WHERE asset=a.id
      ) v WHERE a.kind=ANY($1)
    $q$,ns) INTO result USING allowed;
    RETURN jsonb_build_object('assets',result,'allowed',allowed);
  END IF;
  IF k IS NULL OR NOT k=ANY(allowed) THEN RAISE insufficient_privilege; END IF;
  IF op='get' THEN
    EXECUTE format('SELECT to_jsonb(a) FROM %I.studio_asset a WHERE id=$1 AND kind=$2',ns)
      INTO result USING obj,k;
    RETURN result;
  END IF;
  IF op='history' THEN
    EXECUTE format($q$
      SELECT jsonb_agg(to_jsonb(s)-'actor' ORDER BY revision DESC)
      FROM %1$I.studio_snapshot s JOIN %1$I.studio_asset a ON a.id=s.asset
      WHERE a.id=$1 AND a.kind=$2
    $q$,ns) INTO result USING obj,k;
    RETURN result;
  END IF;
  IF op IS DISTINCT FROM 'publish' THEN RAISE insufficient_privilege; END IF;
  parent_kind := CASE k WHEN 'dataset' THEN 'connection' WHEN 'pipeline' THEN 'dataset' END;
  IF parent_kind IS NOT NULL THEN
    IF NOT parent_kind=ANY(allowed) THEN RAISE insufficient_privilege; END IF;
    EXECUTE format('SELECT id FROM %I.studio_asset WHERE id=$1 AND kind=$2 FOR SHARE',ns)
      INTO parent_id USING parent_id,parent_kind;
    IF parent_id IS NULL THEN RAISE insufficient_privilege; END IF;
    IF k='pipeline' THEN
      EXECUTE format('SELECT id FROM %I.studio_snapshot WHERE asset=$1 ORDER BY revision DESC LIMIT 1',ns)
        INTO source_id USING parent_id;
      IF source_id IS NULL OR source_id IS DISTINCT FROM (args->>'source')::uuid THEN RETURN NULL; END IF;
    END IF;
  END IF;
  IF obj IS NULL THEN
    EXECUTE format('INSERT INTO %I.studio_asset(kind,name,parent,config,credential,creator)
      VALUES($1,$2,$3,$4,$5,$6) RETURNING id',ns) INTO obj
      USING k,args->>'name',parent_id,args->'config',args->>'credential',who;
  ELSE
    IF k='connection' THEN RAISE insufficient_privilege; END IF;
    EXECUTE format('SELECT id FROM %I.studio_asset WHERE id=$1 AND kind=$2 AND parent=$3 FOR UPDATE',ns)
      INTO obj USING obj,k,parent_id;
    IF obj IS NULL THEN RAISE insufficient_privilege; END IF;
  END IF;
  IF k<>'connection' THEN
    EXECUTE format('SELECT coalesce(max(revision),0) FROM %I.studio_snapshot WHERE asset=$1',ns)
      INTO prev USING obj;
    IF prev IS DISTINCT FROM (args->>'revision')::int THEN RETURN NULL; END IF;
    EXECUTE format('INSERT INTO %I.studio_snapshot(id,asset,revision,source_snapshot,row_count,bytes,fields,actor)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8)',ns)
      USING (args->>'snapshot')::uuid,obj,prev+1,source_id,(args->>'rows')::int,
            (args->>'bytes')::bigint,args->'fields',who;
  END IF;
  RETURN jsonb_build_object('id',obj);
END
$fn$;
ALTER FUNCTION ca_saas.local_studio(bytea,text,text,jsonb) OWNER TO ca_local_provisioner;
REVOKE ALL ON FUNCTION ca_saas.local_studio(bytea,text,text,jsonb) FROM PUBLIC,coreanalytics_pipeline_worker;
GRANT EXECUTE ON FUNCTION ca_saas.local_studio(bytea,text,text,jsonb) TO coreanalytics_app;
COMMIT;
