\set ON_ERROR_STOP on
BEGIN;
DO $$ BEGIN
 IF current_database() <> 'coreanalytics_c1_test' THEN
  RAISE EXCEPTION 'Wrong database; test only'; END IF;
END $$;
REVOKE INSERT (user_id,username,display_name,email,email_normalized,is_active)
 ON ca_identity.user_account FROM coreanalytics_e7a2_voice_migrator;
REVOKE SELECT (username,email,email_normalized,is_active)
 ON ca_identity.user_account FROM coreanalytics_e7a2_voice_migrator;
-- SELECT(user_id) intentionally preserved for candidate Voice transfer.
COMMIT;
