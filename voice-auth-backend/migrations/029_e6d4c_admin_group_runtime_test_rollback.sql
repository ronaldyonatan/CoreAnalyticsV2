-- Isolated test rollback: only removes E6-D4C mapping table; does not touch Ownership.
\set ON_ERROR_STOP on
BEGIN;
DO $$ BEGIN
 IF current_database()<>'coreanalytics_c1_test' THEN RAISE EXCEPTION 'STOP: wrong DB'; END IF;
END $$;
DROP TABLE IF EXISTS ca_studio.object_admin_group;
COMMIT;
