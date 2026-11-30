\set ON_ERROR_STOP on
BEGIN READ ONLY;
DO $$
DECLARE
  v_fn oid;
BEGIN
 IF current_database() <> 'coreanalytics_c1_test' THEN
   RAISE EXCEPTION 'TEST_DATABASE_ONLY';
 END IF;
 SELECT to_regprocedure('ca_studio.e6e4d3d_write_test(uuid,text,uuid,text,text,text,integer,text,text,text,smallint,bytea,bytea)') INTO v_fn;
 IF v_fn IS NULL THEN RAISE EXCEPTION 'E6E4D3D1_FUNCTION_MISSING'; END IF;
 IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='coreanalytics_connections_writer' AND NOT rolcanlogin) THEN
   RAISE EXCEPTION 'WRITER_NOLOGIN_PREREQUISITE_MISSING';
 END IF;
 IF has_function_privilege('coreanalytics_app',v_fn,'EXECUTE') THEN
   RAISE EXCEPTION 'APP_EXECUTE_EXPOSED';
 END IF;
 IF pg_has_role('coreanalytics_app','coreanalytics_connections_writer','MEMBER') THEN
   RAISE EXCEPTION 'APP_WRITER_MEMBERSHIP_EXPOSED';
 END IF;
 IF has_table_privilege('coreanalytics_app','ca_studio.e6e4_connection_secret_test','SELECT') THEN
   RAISE EXCEPTION 'VAULT_SELECT_EXPOSED';
 END IF;
 RAISE NOTICE 'PASS: writer privilege boundary remains closed';
END $$;
SELECT
  r.rolname AS designated_writer,
  r.rolcanlogin AS writer_can_login,
  p.prosecdef AS security_definer,
  position('session_user' in pg_get_functiondef(p.oid)) > 0 AS function_uses_session_user,
  has_function_privilege('coreanalytics_app',p.oid,'EXECUTE') AS app_can_execute,
  has_function_privilege('coreanalytics_connections_writer',p.oid,'EXECUTE') AS writer_can_execute
FROM pg_roles r
CROSS JOIN pg_proc p
WHERE r.rolname='coreanalytics_connections_writer'
  AND p.oid = to_regprocedure('ca_studio.e6e4d3d_write_test(uuid,text,uuid,text,text,text,integer,text,text,text,smallint,bytea,bytea)');
ROLLBACK;
SELECT 'PASS: E6-E4D3D2 PREFLIGHT (READ-ONLY; NO ROLE OR GRANT CHANGES)' AS result;
