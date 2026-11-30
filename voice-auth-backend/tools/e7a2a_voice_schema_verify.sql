\set ON_ERROR_STOP on
BEGIN;
DO $$ DECLARE t text; BEGIN
 IF current_database() NOT IN ('coreanalytics_c1_test','coreanalytics_c1_staging') THEN
  RAISE EXCEPTION 'STOP: test or staging only'; END IF;
 FOREACH t IN ARRAY ARRAY['e7a2_voice_profile_candidate','e7a2_voice_sample_candidate'] LOOP
  IF to_regclass('ca_identity.'||t) IS NULL THEN RAISE EXCEPTION 'Missing %',t; END IF;
  IF has_table_privilege('coreanalytics_app','ca_identity.'||t,'SELECT')
   OR has_table_privilege('coreanalytics_app','ca_identity.'||t,'INSERT')
   OR has_table_privilege('coreanalytics_app','ca_identity.'||t,'UPDATE')
   OR has_table_privilege('coreanalytics_app','ca_identity.'||t,'DELETE') THEN
   RAISE EXCEPTION 'App has forbidden privilege on %',t;
  END IF;
 END LOOP;
 IF (SELECT count(*) FROM ca_identity.e7a2_voice_profile_candidate) <> 0
   OR (SELECT count(*) FROM ca_identity.e7a2_voice_sample_candidate) <> 0 THEN
   RAISE EXCEPTION 'Expected empty candidate tables';
 END IF;
 RAISE NOTICE 'PASS: candidate voice tables empty and inaccessible to coreanalytics_app';
END $$;
SELECT 'PASS: E7-A2A VOICE SCHEMA ISOLATION (NO VOICE DATA COPIED)' AS result;
ROLLBACK;
