\set ON_ERROR_STOP on
-- Read-only, test DB only. Inspect other callable SECURITY DEFINER entry points.
BEGIN READ ONLY;
DO $$ BEGIN
 IF current_database() <> 'coreanalytics_c1_test' THEN
  RAISE EXCEPTION 'E6-E4D3B_TEST_DB_ONLY';
 END IF;
END $$;
SELECT
  p.oid::regprocedure AS function_signature,
  p.prosecdef AS security_definer,
  pg_catalog.has_function_privilege('coreanalytics_app',p.oid,'EXECUTE') AS app_can_execute
FROM pg_catalog.pg_proc p
JOIN pg_catalog.pg_namespace n ON n.oid=p.pronamespace
WHERE n.nspname='ca_studio' AND p.prosecdef
ORDER BY p.proname, p.oid::regprocedure::text;
SELECT
  c.relname AS table_name,
  pg_catalog.has_table_privilege('coreanalytics_app',c.oid,'INSERT') AS app_insert,
  pg_catalog.has_table_privilege('coreanalytics_app',c.oid,'UPDATE') AS app_update,
  pg_catalog.has_table_privilege('coreanalytics_app',c.oid,'DELETE') AS app_delete,
  pg_catalog.has_table_privilege('coreanalytics_app',c.oid,'SELECT') AS app_select
FROM pg_catalog.pg_class c
JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace
WHERE n.nspname='ca_studio' AND c.relkind IN ('r','p')
  AND c.relname IN ('e6e4b_connection_test','e6e4b_audit_test','e6e4_connection_secret_test')
ORDER BY c.relname;
ROLLBACK;
