\set ON_ERROR_STOP on
BEGIN;
DO $$ BEGIN IF current_database()<>'coreanalytics_c1_test' THEN RAISE EXCEPTION 'TEST_DB_ONLY'; END IF; END $$;
DROP FUNCTION IF EXISTS ca_studio.e6e4d3d_write_test(uuid,text,uuid,text,text,text,integer,text,text,text,smallint,bytea,bytea);
REVOKE USAGE ON SCHEMA ca_studio FROM coreanalytics_connections_writer;
DO $$ BEGIN
 IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='coreanalytics_connections_writer') THEN
  IF (SELECT rolcanlogin FROM pg_roles WHERE rolname='coreanalytics_connections_writer') THEN
   RAISE EXCEPTION 'WRITER_ROLE_LOGIN_ENABLED: manual review required';
  END IF;
  DROP ROLE coreanalytics_connections_writer;
 END IF;
END $$;
COMMIT;
