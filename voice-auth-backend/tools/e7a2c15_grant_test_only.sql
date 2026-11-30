\set ON_ERROR_STOP on
-- Apply with PostgreSQL administrator to coreanalytics_c1_test ONLY.
BEGIN;
DO $$ BEGIN
 IF current_database() <> 'coreanalytics_c1_test' THEN
  RAISE EXCEPTION 'Wrong database; test only';
 END IF;
 IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='coreanalytics_e7a2_voice_migrator' AND NOT rolcanlogin) THEN
  RAISE EXCEPTION 'Expected NOLOGIN role missing';
 END IF;
END $$;
GRANT SELECT (email_normalized,is_active) ON ca_identity.user_account TO coreanalytics_e7a2_voice_migrator;
GRANT INSERT (user_id,username,display_name,email,email_normalized,is_active)
 ON ca_identity.user_account TO coreanalytics_e7a2_voice_migrator;
DO $$ BEGIN
 IF has_column_privilege('coreanalytics_e7a2_voice_migrator','ca_identity.user_account','password_hash','SELECT')
 OR has_column_privilege('coreanalytics_e7a2_voice_migrator','ca_identity.user_account','password_hash','INSERT')
 OR has_table_privilege('coreanalytics_e7a2_voice_migrator','ca_identity.user_account','UPDATE')
 OR has_table_privilege('coreanalytics_e7a2_voice_migrator','ca_identity.user_account','DELETE')
 THEN RAISE EXCEPTION 'Unsafe identity privilege'; END IF;
END $$;
COMMIT;
