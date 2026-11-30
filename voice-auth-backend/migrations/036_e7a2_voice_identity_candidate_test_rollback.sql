\set ON_ERROR_STOP on
BEGIN;
DO $$ BEGIN
 IF current_database() NOT IN ('coreanalytics_c1_test','coreanalytics_c1_staging') THEN
  RAISE EXCEPTION 'STOP: test or staging only'; END IF;
 IF to_regclass('ca_identity.e7a2_voice_sample_candidate') IS NOT NULL AND
    (SELECT count(*) FROM ca_identity.e7a2_voice_sample_candidate) > 0 THEN
  RAISE EXCEPTION 'STOP: sample table not empty'; END IF;
 IF to_regclass('ca_identity.e7a2_voice_profile_candidate') IS NOT NULL AND
    (SELECT count(*) FROM ca_identity.e7a2_voice_profile_candidate) > 0 THEN
  RAISE EXCEPTION 'STOP: profile table not empty'; END IF;
END $$;
DROP TABLE IF EXISTS ca_identity.e7a2_voice_sample_candidate;
DROP TABLE IF EXISTS ca_identity.e7a2_voice_profile_candidate;
COMMIT;
