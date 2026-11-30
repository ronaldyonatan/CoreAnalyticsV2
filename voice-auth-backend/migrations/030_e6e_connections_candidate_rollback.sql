\set ON_ERROR_STOP on
BEGIN;
DO $$ BEGIN IF current_database()<>'coreanalytics_c1_test' THEN RAISE EXCEPTION 'TEST ONLY wrong DB'; END IF; END $$;
DROP TABLE IF EXISTS ca_studio.e6e_connection_candidate;
COMMIT;
