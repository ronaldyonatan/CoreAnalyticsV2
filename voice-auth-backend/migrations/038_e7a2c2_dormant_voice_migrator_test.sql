\set ON_ERROR_STOP on
-- NOLOGIN migration role for isolated voice candidate tables, TEST/STAGING only.
BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '20s';
DO $$ BEGIN
 IF current_database() NOT IN ('coreanalytics_c1_test','coreanalytics_c1_staging') THEN
   RAISE EXCEPTION 'STOP: test/staging database only'; END IF;
 IF to_regclass('ca_identity.e7a2_voice_profile_candidate') IS NULL
    OR to_regclass('ca_identity.e7a2_voice_sample_candidate') IS NULL
    OR to_regclass('ca_identity.user_account') IS NULL THEN
   RAISE EXCEPTION 'STOP: prerequisites missing'; END IF;
 IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname='coreanalytics_e7a2_voice_migrator') THEN
   RAISE EXCEPTION 'STOP: migrator exists; inspect it'; END IF;
 CREATE ROLE coreanalytics_e7a2_voice_migrator NOLOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
END $$;
GRANT USAGE ON SCHEMA ca_identity TO coreanalytics_e7a2_voice_migrator;
GRANT SELECT (user_id) ON ca_identity.user_account TO coreanalytics_e7a2_voice_migrator;
GRANT SELECT, INSERT ON ca_identity.e7a2_voice_profile_candidate,
                        ca_identity.e7a2_voice_sample_candidate TO coreanalytics_e7a2_voice_migrator;
DO $$ BEGIN
 IF pg_has_role('coreanalytics_app','coreanalytics_e7a2_voice_migrator','MEMBER')
   OR (SELECT rolcanlogin FROM pg_roles WHERE rolname='coreanalytics_e7a2_voice_migrator')
   OR has_table_privilege('coreanalytics_app','ca_identity.e7a2_voice_profile_candidate','INSERT')
   OR has_table_privilege('coreanalytics_app','ca_identity.e7a2_voice_sample_candidate','INSERT') THEN
    RAISE EXCEPTION 'STOP: unsafe role isolation'; END IF;
 RAISE NOTICE 'PASS: dormant voice migrator NOLOGIN; no app role grant';
END $$;
COMMIT;
