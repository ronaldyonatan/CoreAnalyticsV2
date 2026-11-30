\set ON_ERROR_STOP on
BEGIN;
DO $$ BEGIN
 IF current_database() <> 'coreanalytics_c1_test' THEN
  RAISE EXCEPTION 'E6-E4A TEST ONLY: wrong database';
 END IF;
END $$;
DROP TABLE IF EXISTS ca_studio.e6e4_connection_secret_test;
COMMIT;
