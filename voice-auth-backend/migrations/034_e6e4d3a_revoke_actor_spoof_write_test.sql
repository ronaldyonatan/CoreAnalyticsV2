\set ON_ERROR_STOP on
-- E6-E4D3A definitive repair. Only for isolated test DB.
-- No database data changes; idempotent revocation of unsafe arbitrary-actor RPC.
BEGIN;
DO $$
DECLARE
  target regprocedure := to_regprocedure('ca_studio.e6e4b_write_test(uuid,text,uuid,text,text,text,integer,text,text,text,smallint,bytea,bytea)');
BEGIN
  IF current_database() <> 'coreanalytics_c1_test' THEN
    RAISE EXCEPTION 'E6-E4D3A_TEST_DB_ONLY';
  END IF;
  IF target IS NULL THEN
    RAISE EXCEPTION 'E6-E4D3A_PREREQUISITE_033_MISSING_OR_SIGNATURE_CHANGED';
  END IF;
  IF NOT (SELECT p.prosecdef FROM pg_catalog.pg_proc p WHERE p.oid = target::oid) THEN
    RAISE EXCEPTION 'E6-E4D3A_EXPECTED_SECURITY_DEFINER_MISSING';
  END IF;
END $$;
REVOKE EXECUTE ON FUNCTION ca_studio.e6e4b_write_test(uuid,text,uuid,text,text,text,integer,text,text,text,smallint,bytea,bytea) FROM PUBLIC, coreanalytics_app;
DO $$
DECLARE target regprocedure := to_regprocedure('ca_studio.e6e4b_write_test(uuid,text,uuid,text,text,text,integer,text,text,text,smallint,bytea,bytea)');
BEGIN
  IF pg_catalog.has_function_privilege('coreanalytics_app', target::oid, 'EXECUTE') THEN
    RAISE EXCEPTION 'E6-E4D3A_APP_STILL_HAS_EXECUTE';
  END IF;
  IF pg_catalog.has_table_privilege('coreanalytics_app','ca_studio.e6e4_connection_secret_test','SELECT') THEN
    RAISE EXCEPTION 'E6-E4D3A_APP_CAN_READ_VAULT';
  END IF;
  RAISE NOTICE 'PASS: arbitrary-actor SQL write denied; vault SELECT denied';
END $$;
COMMIT;
