\set ON_ERROR_STOP on
BEGIN READ ONLY;
DO $$
DECLARE t text;
BEGIN
 IF current_database() NOT IN ('coreanalytics_c1_test','coreanalytics_c1_staging') THEN
  RAISE EXCEPTION 'STOP: wrong database';
 END IF;
 IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='coreanalytics_e7a2_voice_reader' AND NOT rolcanlogin) THEN
  RAISE EXCEPTION 'STOP: reader role missing or can LOGIN';
 END IF;
 IF pg_has_role('coreanalytics_app','coreanalytics_e7a2_voice_reader','MEMBER') THEN
  RAISE EXCEPTION 'STOP: app role is reader member';
 END IF;
 FOREACH t IN ARRAY ARRAY['e7a2_voice_profile_candidate','e7a2_voice_sample_candidate'] LOOP
  IF has_table_privilege('coreanalytics_app','ca_identity.'||t,'SELECT')
     OR has_table_privilege('coreanalytics_app','ca_identity.'||t,'INSERT')
     OR has_table_privilege('coreanalytics_app','ca_identity.'||t,'UPDATE')
     OR has_table_privilege('coreanalytics_app','ca_identity.'||t,'DELETE') THEN
   RAISE EXCEPTION 'STOP: app privilege on %',t;
  END IF;
  IF NOT has_table_privilege('coreanalytics_e7a2_voice_reader','ca_identity.'||t,'SELECT')
     OR has_table_privilege('coreanalytics_e7a2_voice_reader','ca_identity.'||t,'INSERT')
     OR has_table_privilege('coreanalytics_e7a2_voice_reader','ca_identity.'||t,'UPDATE')
     OR has_table_privilege('coreanalytics_e7a2_voice_reader','ca_identity.'||t,'DELETE') THEN
   RAISE EXCEPTION 'STOP: reader privilege on %',t;
  END IF;
 END LOOP;
 RAISE NOTICE 'PASS: E7-A2B isolated reader rights';
END $$;
-- Verify effective access as the reader without reading embedding contents.
SET LOCAL ROLE coreanalytics_e7a2_voice_reader;
SELECT count(*) AS candidate_active_profiles FROM ca_identity.e7a2_voice_profile_candidate WHERE profile_status='ACTIVE';
RESET ROLE;
SELECT rolname,rolcanlogin FROM pg_roles WHERE rolname='coreanalytics_e7a2_voice_reader';
SELECT 'PASS: E7-A2B READ PRIVILEGE VERIFICATION (NO BIOMETRIC ROWS READ)' AS result;
ROLLBACK;
