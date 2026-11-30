\set ON_ERROR_STOP on
-- Test-only login account without credentials. No connectivity until password is separately set.
BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '20s';
DO $$
BEGIN
 IF current_database() <> 'coreanalytics_c1_test' THEN
   RAISE EXCEPTION 'STOP: migration 039 only allowed in coreanalytics_c1_test';
 END IF;
 IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'coreanalytics_e7a2_voice_migrator' AND NOT rolcanlogin) THEN
   RAISE EXCEPTION 'STOP: NOLOGIN migrator role missing';
 END IF;
 IF EXISTS (SELECT FROM pg_roles WHERE rolname = 'coreanalytics_e7a2_voice_transfer_login') THEN
   RAISE EXCEPTION 'STOP: transfer login already exists; inspect instead of rerunning';
 END IF;
 IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'coreanalytics_app') THEN
   RAISE EXCEPTION 'STOP: application role missing';
 END IF;
 CREATE ROLE coreanalytics_e7a2_voice_transfer_login
   LOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS
   PASSWORD NULL;
END $$;
GRANT coreanalytics_e7a2_voice_migrator TO coreanalytics_e7a2_voice_transfer_login;
-- PostgreSQL roles are CLUSTER-WIDE. The new login has no password and
-- must never be used to access production or be granted to the app role.
DO $$ BEGIN
 IF pg_has_role('coreanalytics_app','coreanalytics_e7a2_voice_migrator','MEMBER')
    OR pg_has_role('coreanalytics_app','coreanalytics_e7a2_voice_transfer_login','MEMBER')
    OR (SELECT rolcanlogin FROM pg_roles WHERE rolname='coreanalytics_e7a2_voice_migrator')
    OR (SELECT rolpassword IS NOT NULL FROM pg_authid WHERE rolname='coreanalytics_e7a2_voice_transfer_login')
    OR has_table_privilege('coreanalytics_app','ca_identity.e7a2_voice_profile_candidate','INSERT')
    OR has_table_privilege('coreanalytics_app','ca_identity.e7a2_voice_sample_candidate','INSERT')
 THEN RAISE EXCEPTION 'STOP: privilege boundary violation'; END IF;
 RAISE NOTICE 'PASS: test transfer login created without password; app isolated';
END $$;
COMMIT;
