-- E6-C isolated staging rollback; does not touch E6-B / ownership read model.
\set ON_ERROR_STOP on
BEGIN;
DO $$ BEGIN
 IF current_database() <> 'coreanalytics_c1_test' THEN
  RAISE EXCEPTION 'E6-C rollback is test-only: %', current_database();
 END IF;
END $$;
DROP TABLE IF EXISTS ca_studio.e6c_snapshot;
COMMIT;
