\set ON_ERROR_STOP on
BEGIN;
DO $$ BEGIN
 IF current_database() <> 'coreanalytics_c1_test' THEN
  RAISE EXCEPTION 'STOP: E6-E2 test database only';
 END IF;
 IF to_regclass('ca_studio.e6e_connection_candidate') IS NULL
   OR to_regclass('ca_studio.object_admin_group') IS NULL THEN
  RAISE EXCEPTION 'Missing 030 or 029 migration';
 END IF;
 IF (SELECT count(*) FROM ca_studio.e6e_connection_candidate) <> 8 THEN
  RAISE EXCEPTION 'Unexpected Connections candidate count';
 END IF;
 IF EXISTS (SELECT 1 FROM ca_studio.e6e_connection_candidate WHERE credential_state <> 'REKEY_REQUIRED') THEN
  RAISE EXCEPTION 'Unexpected credential status';
 END IF;
END $$;
GRANT SELECT ON ca_studio.e6e_connection_candidate TO coreanalytics_app;
COMMIT;
