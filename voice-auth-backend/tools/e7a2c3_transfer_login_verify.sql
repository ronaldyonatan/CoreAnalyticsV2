\set ON_ERROR_STOP on
BEGIN READ ONLY;
DO $$
DECLARE l record; m record;
BEGIN
 IF current_database() <> 'coreanalytics_c1_test' THEN RAISE EXCEPTION 'STOP: wrong DB'; END IF;
 SELECT rolcanlogin, rolinherit, rolsuper, rolcreatedb, rolcreaterole, rolreplication, rolbypassrls
 INTO STRICT l FROM pg_roles WHERE rolname='coreanalytics_e7a2_voice_transfer_login';
 SELECT rolcanlogin INTO STRICT m FROM pg_roles WHERE rolname='coreanalytics_e7a2_voice_migrator';
 IF NOT l.rolcanlogin OR l.rolinherit OR l.rolsuper OR l.rolcreatedb
    OR l.rolcreaterole OR l.rolreplication OR l.rolbypassrls OR m.rolcanlogin
    OR NOT pg_has_role('coreanalytics_e7a2_voice_transfer_login','coreanalytics_e7a2_voice_migrator','MEMBER')
    OR pg_has_role('coreanalytics_app','coreanalytics_e7a2_voice_transfer_login','MEMBER')
    OR pg_has_role('coreanalytics_app','coreanalytics_e7a2_voice_migrator','MEMBER')
    OR has_table_privilege('coreanalytics_app','ca_identity.e7a2_voice_profile_candidate','INSERT')
    OR has_table_privilege('coreanalytics_app','ca_identity.e7a2_voice_sample_candidate','INSERT')
    OR has_table_privilege('coreanalytics_e7a2_voice_transfer_login','ca_identity.e7a2_voice_profile_candidate','INSERT')
    OR has_table_privilege('coreanalytics_e7a2_voice_transfer_login','ca_identity.e7a2_voice_sample_candidate','INSERT')
 THEN RAISE EXCEPTION 'STOP: unexpected login/role permissions'; END IF;
 RAISE NOTICE 'PASS: login role is NOINHERIT; write requires explicit SET ROLE; app denied';
END $$;
SELECT rolname, rolcanlogin, rolinherit FROM pg_roles
 WHERE rolname IN ('coreanalytics_e7a2_voice_transfer_login','coreanalytics_e7a2_voice_migrator') ORDER BY rolname;
SELECT count(*) AS candidate_profiles FROM ca_identity.e7a2_voice_profile_candidate;
SELECT count(*) AS candidate_samples FROM ca_identity.e7a2_voice_sample_candidate;
ROLLBACK;
SELECT 'PASS: E7-A2C3 RESTRICTED LOGIN PREFLIGHT (NO BIOMETRIC TRANSFER)' AS result;
