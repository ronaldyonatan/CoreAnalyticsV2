\set ON_ERROR_STOP on
BEGIN;
DO $$ BEGIN IF current_database() <> 'coreanalytics_c1_test' THEN
 RAISE EXCEPTION 'STOP: test DB only'; END IF; END $$;
REVOKE SELECT ON ca_studio.e6e_connection_candidate FROM coreanalytics_app;
COMMIT;
