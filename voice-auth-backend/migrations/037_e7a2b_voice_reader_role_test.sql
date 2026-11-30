\set ON_ERROR_STOP on
-- E7-A2B: closed biometric read boundary. TEST/STAGING ONLY; no LOGIN is created.
BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '20s';
DO $$
BEGIN
 IF current_database() NOT IN ('coreanalytics_c1_test','coreanalytics_c1_staging') THEN
   RAISE EXCEPTION 'STOP: wrong database %', current_database();
 END IF;
 IF to_regclass('ca_identity.e7a2_voice_profile_candidate') IS NULL
    OR to_regclass('ca_identity.e7a2_voice_sample_candidate') IS NULL THEN
   RAISE EXCEPTION 'STOP: migration 036 missing';
 END IF;
 IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='coreanalytics_app') THEN
   RAISE EXCEPTION 'STOP: missing app role';
 END IF;
END $$;
DO $$
BEGIN
 IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname='coreanalytics_e7a2_voice_reader') THEN
   RAISE EXCEPTION 'STOP: reader role already exists; inspect and do not overwrite';
 END IF;
 CREATE ROLE coreanalytics_e7a2_voice_reader NOLOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
END $$;
GRANT USAGE ON SCHEMA ca_identity TO coreanalytics_e7a2_voice_reader;
GRANT SELECT ON TABLE ca_identity.e7a2_voice_profile_candidate,
                      ca_identity.e7a2_voice_sample_candidate TO coreanalytics_e7a2_voice_reader;
REVOKE ALL ON TABLE ca_identity.e7a2_voice_profile_candidate,
                    ca_identity.e7a2_voice_sample_candidate FROM PUBLIC, coreanalytics_app;
DO $$
DECLARE t text;
BEGIN
 IF (SELECT rolcanlogin FROM pg_roles WHERE rolname='coreanalytics_e7a2_voice_reader') THEN
   RAISE EXCEPTION 'STOP: reader is LOGIN';
 END IF;
 IF pg_has_role('coreanalytics_app','coreanalytics_e7a2_voice_reader','MEMBER') THEN
   RAISE EXCEPTION 'STOP: app inherits or can assume sensitive reader';
 END IF;
 FOREACH t IN ARRAY ARRAY['e7a2_voice_profile_candidate','e7a2_voice_sample_candidate'] LOOP
   IF has_table_privilege('coreanalytics_app','ca_identity.'||t,'SELECT')
      OR has_table_privilege('coreanalytics_app','ca_identity.'||t,'INSERT')
      OR has_table_privilege('coreanalytics_app','ca_identity.'||t,'UPDATE')
      OR has_table_privilege('coreanalytics_app','ca_identity.'||t,'DELETE') THEN
       RAISE EXCEPTION 'STOP: app has biometric table privilege on %', t;
   END IF;
   IF NOT has_table_privilege('coreanalytics_e7a2_voice_reader','ca_identity.'||t,'SELECT')
      OR has_table_privilege('coreanalytics_e7a2_voice_reader','ca_identity.'||t,'INSERT')
      OR has_table_privilege('coreanalytics_e7a2_voice_reader','ca_identity.'||t,'UPDATE')
      OR has_table_privilege('coreanalytics_e7a2_voice_reader','ca_identity.'||t,'DELETE') THEN
      RAISE EXCEPTION 'STOP: reader privilege mismatch on %', t;
   END IF;
 END LOOP;
 RAISE NOTICE 'PASS: biometric candidate reader NOLOGIN; app denied, reader SELECT-only';
END $$;
COMMIT;
