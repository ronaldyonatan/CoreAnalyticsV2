-- DESTRUCTIVE to E6-D test-only candidates; does not touch E6-C snapshots or active owners.
\set ON_ERROR_STOP on
BEGIN;
DO $$ BEGIN
 IF current_database()<>'coreanalytics_c1_test' THEN
  RAISE EXCEPTION 'Wrong database';
 END IF;
END $$;
DROP TABLE IF EXISTS ca_studio.e6d_share_candidate;
DROP TABLE IF EXISTS ca_studio.e6d_admin_group_candidate;
DROP TABLE IF EXISTS ca_studio.e6d_owner_candidate;
COMMIT;
