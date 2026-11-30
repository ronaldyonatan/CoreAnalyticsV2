\set ON_ERROR_STOP on
-- E7-A2C12 positive authentication check. Read-only, no SET ROLE, no biometric reads/writes.
-- Look up relation OIDs in pg_catalog instead of resolving schema-qualified regclass
-- as the unprivileged login (which intentionally lacks ca_identity.USAGE).
BEGIN READ ONLY;
DO $$
DECLARE
    profile_oid oid;
    sample_oid oid;
BEGIN
    IF current_database() <> 'coreanalytics_c1_test'
       OR session_user <> 'coreanalytics_e7a2_voice_transfer_login'
       OR current_user <> 'coreanalytics_e7a2_voice_transfer_login' THEN
       RAISE EXCEPTION 'STOP: wrong user or database';
    END IF;

    SELECT c.oid INTO profile_oid
      FROM pg_catalog.pg_class c
      JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
     WHERE n.nspname = 'ca_identity'
       AND c.relname = 'e7a2_voice_profile_candidate'
       AND c.relkind IN ('r', 'p');

    SELECT c.oid INTO sample_oid
      FROM pg_catalog.pg_class c
      JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
     WHERE n.nspname = 'ca_identity'
       AND c.relname = 'e7a2_voice_sample_candidate'
       AND c.relkind IN ('r', 'p');

    IF profile_oid IS NULL OR sample_oid IS NULL THEN
       RAISE EXCEPTION 'STOP: expected candidate tables not found';
    END IF;

    IF has_table_privilege(current_user, profile_oid, 'INSERT')
       OR has_table_privilege(current_user, sample_oid, 'INSERT') THEN
       RAISE EXCEPTION 'STOP: direct biometric INSERT unexpectedly permitted';
    END IF;

    RAISE NOTICE 'PASS: authenticated transfer LOGIN; direct biometric INSERT denied';
END $$;
ROLLBACK;
SELECT 'E7-A2C12 POSITIVE SCRAM TEST PASS; NO DATA WRITES' AS result;
