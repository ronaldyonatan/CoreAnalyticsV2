\set ON_ERROR_STOP on
BEGIN READ ONLY;
DO $$
DECLARE target regprocedure := to_regprocedure('ca_studio.e6e4b_write_test(uuid,text,uuid,text,text,text,integer,text,text,text,smallint,bytea,bytea)');
BEGIN
  IF current_database() <> 'coreanalytics_c1_test' THEN
    RAISE EXCEPTION 'E6-E4D3A_TEST_DB_ONLY';
  END IF;
  IF target IS NULL THEN
    RAISE EXCEPTION 'E6-E4D3A_PREREQUISITE_033_MISSING_OR_SIGNATURE_CHANGED';
  END IF;
  IF pg_catalog.has_function_privilege('coreanalytics_app',target::oid,'EXECUTE') THEN
    RAISE EXCEPTION 'E6-E4D3A_APP_STILL_HAS_EXECUTE';
  END IF;
  IF pg_catalog.has_table_privilege('coreanalytics_app','ca_studio.e6e4_connection_secret_test','SELECT') THEN
    RAISE EXCEPTION 'E6-E4D3A_APP_CAN_READ_VAULT';
  END IF;
  RAISE NOTICE 'PASS: spoofable SQL RPC and vault direct SELECT denied';
END $$;
SET LOCAL ROLE coreanalytics_app;
DO $$
DECLARE target regprocedure := to_regprocedure('ca_studio.e6e4b_write_test(uuid,text,uuid,text,text,text,integer,text,text,text,smallint,bytea,bytea)');
BEGIN
  IF pg_catalog.has_function_privilege(current_user,target::oid,'EXECUTE') THEN
     RAISE EXCEPTION 'E6-E4D3A_EFFECTIVE_ROLE_EXECUTE_GRANTED';
  END IF;
  RAISE NOTICE 'PASS: effective app role cannot EXECUTE spoofable write';
END $$;
RESET ROLE;
ROLLBACK;
SELECT 'PASS: E6-E4D3A TRUST BOUNDARY VERIFIED (NO DATA WRITES)' AS result;
