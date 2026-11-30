\set ON_ERROR_STOP on
BEGIN;
DO $$ BEGIN
 IF current_database() NOT IN ('coreanalytics_c1_test','coreanalytics_c1_staging') THEN
   RAISE EXCEPTION 'STOP: wrong database';
 END IF;
 IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='coreanalytics_e7a2_voice_reader') THEN
   RAISE EXCEPTION 'STOP: reader role missing; do not guess';
 END IF;
END $$;
REVOKE SELECT ON TABLE ca_identity.e7a2_voice_profile_candidate,
                       ca_identity.e7a2_voice_sample_candidate FROM coreanalytics_e7a2_voice_reader;
REVOKE USAGE ON SCHEMA ca_identity FROM coreanalytics_e7a2_voice_reader;
DROP ROLE coreanalytics_e7a2_voice_reader;
COMMIT;
