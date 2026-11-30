-- E6-B candidate rollback; isolated database ONLY.
\set ON_ERROR_STOP on
BEGIN;
DO $$ BEGIN
 IF current_database() <> 'coreanalytics_c1_test' THEN
  RAISE EXCEPTION 'E6-B rollback refuses database %', current_database();
 END IF;
END $$;
DROP TABLE IF EXISTS ca_studio.object_share;
DROP TABLE IF EXISTS ca_studio.object_owner;
-- Do not drop ca_studio: other objects may have been added independently.
COMMIT;
