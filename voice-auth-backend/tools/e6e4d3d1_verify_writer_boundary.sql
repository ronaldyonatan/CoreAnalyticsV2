\set ON_ERROR_STOP on
BEGIN;
DO $$ BEGIN
 IF current_database() <> 'coreanalytics_c1_test' THEN RAISE EXCEPTION 'TEST_DB_ONLY'; END IF;
 IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='coreanalytics_connections_writer' AND NOT rolcanlogin AND NOT rolsuper) THEN RAISE EXCEPTION 'WRITER_MUST_BE_NOLOGIN'; END IF;
 IF pg_has_role('coreanalytics_app','coreanalytics_connections_writer','MEMBER') THEN RAISE EXCEPTION 'APP_WRITER_MEMBERSHIP_FORBIDDEN'; END IF;
 IF to_regprocedure('ca_studio.e6e4d3d_write_test(uuid,text,uuid,text,text,text,integer,text,text,text,smallint,bytea,bytea)') IS NULL THEN RAISE EXCEPTION 'WRITER_RPC_MISSING'; END IF;
 IF has_function_privilege('coreanalytics_app','ca_studio.e6e4d3d_write_test(uuid,text,uuid,text,text,text,integer,text,text,text,smallint,bytea,bytea)','EXECUTE') OR has_function_privilege('coreanalytics_app','ca_studio.e6e4b_write_test(uuid,text,uuid,text,text,text,integer,text,text,text,smallint,bytea,bytea)','EXECUTE') THEN RAISE EXCEPTION 'APP_WRITE_EXECUTE_NOT_DENIED'; END IF;
 IF has_table_privilege('coreanalytics_app','ca_studio.e6e4_connection_secret_test','SELECT') THEN RAISE EXCEPTION 'VAULT_READ_EXPOSED'; END IF;
 RAISE NOTICE 'PASS: app denied both RPCs and vault; dedicated writer remains NOLOGIN';
END $$;
SELECT p.oid::regprocedure AS signature, p.prosecdef AS security_definer,
  has_function_privilege('coreanalytics_app',p.oid,'EXECUTE') AS app_can_execute,
  has_function_privilege('coreanalytics_connections_writer',p.oid,'EXECUTE') AS writer_role_can_execute
FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
WHERE n.nspname='ca_studio' AND p.proname IN ('e6e4b_write_test','e6e4d3d_write_test')
ORDER BY p.proname;
ROLLBACK;
SELECT 'PASS: E6-E4D3D1 WRITER ISOLATION PREFLIGHT (NO WRITES)' AS result;
