\set ON_ERROR_STOP on
BEGIN;
DO $$ BEGIN IF current_database()<>'coreanalytics_c1_test' THEN RAISE EXCEPTION 'TEST DB ONLY'; END IF; END $$;
DO $$ BEGIN
 IF EXISTS(SELECT 1 FROM ca_studio.e6e4b_connection_test) THEN
   RAISE EXCEPTION 'Refusing rollback: native test connections still exist. Run fixture cleanup first'; END IF;
END $$;
DROP FUNCTION IF EXISTS ca_studio.e6e4b_write_test(uuid,text,uuid,text,text,text,integer,text,text,text,smallint,bytea,bytea);
DROP TABLE IF EXISTS ca_studio.e6e4b_audit_test;
DROP TABLE IF EXISTS ca_studio.e6e4b_connection_test;
COMMIT;
