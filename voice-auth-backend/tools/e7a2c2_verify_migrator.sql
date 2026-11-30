\set ON_ERROR_STOP on
BEGIN READ ONLY;
DO $$ BEGIN
 IF current_database() NOT IN ('coreanalytics_c1_test','coreanalytics_c1_staging') THEN
  RAISE EXCEPTION 'STOP: wrong database'; END IF;
 IF NOT EXISTS(SELECT 1 FROM pg_roles WHERE rolname='coreanalytics_e7a2_voice_migrator' AND NOT rolcanlogin AND NOT rolsuper) THEN
  RAISE EXCEPTION 'STOP: migrator missing or privileged'; END IF;
 IF pg_has_role('coreanalytics_app','coreanalytics_e7a2_voice_migrator','MEMBER') THEN
  RAISE EXCEPTION 'STOP: app can assume voice migrator'; END IF;
 IF NOT has_table_privilege('coreanalytics_e7a2_voice_migrator','ca_identity.e7a2_voice_profile_candidate','INSERT')
 OR NOT has_table_privilege('coreanalytics_e7a2_voice_migrator','ca_identity.e7a2_voice_sample_candidate','INSERT')
 OR has_table_privilege('coreanalytics_e7a2_voice_migrator','ca_identity.e7a2_voice_profile_candidate','DELETE')
 OR has_table_privilege('coreanalytics_e7a2_voice_migrator','ca_identity.e7a2_voice_sample_candidate','UPDATE')
 OR has_table_privilege('coreanalytics_app','ca_identity.e7a2_voice_profile_candidate','INSERT') THEN
  RAISE EXCEPTION 'STOP: voice migration permissions mismatch'; END IF;
 RAISE NOTICE 'PASS: test-only dormant biometric migrator restricted; app cannot INSERT';
END $$;
SELECT 'PASS: E7-A2C2 MIGRATOR PREFLIGHT (NO BIOMETRIC TRANSFER)' AS result;
ROLLBACK;
