-- Run as the local DB administrator after 138. All fixtures roll back.
BEGIN;
SET LOCAL search_path=pg_catalog,pg_temp;
DO $check$
DECLARE
  org uuid := gen_random_uuid();
  conflict uuid := gen_random_uuid();
  ns text := 'ca_tenant_'||replace(org::text,'-','');
  occupied text := 'ca_tenant_'||replace(conflict::text,'-','');
  db_role text := 'coreanalytics_app';
BEGIN
  IF has_database_privilege(db_role,current_database(),'CREATE')
     OR has_function_privilege(db_role,'ca_saas.init_local_schema(uuid)','EXECUTE')
     OR has_table_privilege(db_role,'ca_saas.tenant_registry','SELECT,INSERT,UPDATE,DELETE') THEN
    RAISE EXCEPTION 'Excessive runtime privileges';
  END IF;
  EXECUTE format('CREATE SCHEMA %I',occupied);
  SET LOCAL ROLE coreanalytics_app;
  BEGIN
    INSERT INTO ca_saas.organization(id,slug,name,settings,modules)
      VALUES (conflict,conflict::text,'Collision','{}',ARRAY['Workspace']);
    RAISE EXCEPTION 'Existing schema was adopted';
  EXCEPTION WHEN duplicate_schema THEN
    NULL;
  END;
  BEGIN
    INSERT INTO ca_saas.organization(id,slug,name,settings,modules)
      VALUES (org,org::text,'Rollback','{}',ARRAY['Workspace']);
    IF to_regnamespace(ns) IS NULL THEN RAISE EXCEPTION 'No schema'; END IF;
    RAISE EXCEPTION SQLSTATE 'Z9001' USING MESSAGE='Simulated failure after tenant initialization';
  EXCEPTION WHEN SQLSTATE 'Z9001' THEN
    NULL;
  END;
  RESET ROLE;
  IF to_regnamespace(ns) IS NOT NULL OR EXISTS (SELECT FROM ca_saas.tenant_registry WHERE org_id IN (org,conflict))
    OR EXISTS (SELECT FROM ca_saas.organization WHERE id IN (org,conflict)) THEN
    RAISE EXCEPTION 'Orphaned tenant after rollback';
  END IF;
  SET LOCAL ROLE coreanalytics_app;
  INSERT INTO ca_saas.organization(id,slug,name,settings,modules)
    VALUES (org,org::text,'Test','{}',ARRAY['Workspace']);
  UPDATE ca_saas.organization SET name='New name',slug='new-'||org::text WHERE id=org;
  RESET ROLE;
  IF NOT ca_saas.local_schema_ready(org) OR NOT EXISTS (
       SELECT FROM ca_saas.tenant_registry WHERE org_id=org AND schema_name=ns AND schema_version=5)
     OR to_regclass(format('%I.group_member',ns)) IS NULL
     OR to_regclass(format('%I.studio_asset',ns)) IS NULL
     OR to_regclass(format('%I.studio_snapshot',ns)) IS NULL
     OR to_regclass(format('%I.studio_run',ns)) IS NULL
     OR to_regclass(format('%I.studio_plan',ns)) IS NULL
     OR has_function_privilege(db_role,'ca_saas.local_studio_work(text,jsonb)','EXECUTE')
     OR to_regclass(format('%I.dashboard',ns)) IS NULL
     OR to_regclass(format('%I.dashboard_chart',ns)) IS NULL
     OR has_function_privilege('coreanalytics_pipeline_worker','ca_saas.local_dashboard(bytea,text,text,jsonb)','EXECUTE')
     OR has_schema_privilege(db_role,ns,'USAGE,CREATE')
     OR has_schema_privilege('coreanalytics_pipeline_worker',ns,'USAGE,CREATE') THEN
    RAISE EXCEPTION 'Wrong tenant mapping or direct schema privileges';
  END IF;
  EXECUTE format('ALTER TABLE %I.tenant_info RENAME TO simulated_missing',ns);
  IF ca_saas.local_schema_ready(org) THEN RAISE EXCEPTION 'Missing metadata not detected'; END IF;
  RAISE NOTICE 'PASS registration, collision, rollback, stable schema, privileges, missing metadata';
END
$check$;
ROLLBACK;
