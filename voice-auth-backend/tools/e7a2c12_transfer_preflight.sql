\set ON_ERROR_STOP on
BEGIN READ ONLY;
DO $$
DECLARE r record; t record; n integer;
BEGIN
 IF current_database() <> 'coreanalytics_c1_test' OR session_user <> 'postgres' THEN
   RAISE EXCEPTION 'STOP: run as postgres on coreanalytics_c1_test'; END IF;
 SELECT rolcanlogin, rolinherit, rolsuper, rolcreatedb, rolcreaterole, rolreplication, rolbypassrls
 INTO STRICT r FROM pg_roles WHERE rolname = 'coreanalytics_e7a2_voice_transfer_login';
 IF r.rolcanlogin OR r.rolinherit OR r.rolsuper OR r.rolcreatedb OR r.rolcreaterole OR r.rolreplication OR r.rolbypassrls THEN
   RAISE EXCEPTION 'STOP: unexpected transfer login role attributes (must still be NOLOGIN)'; END IF;
 IF NOT EXISTS(SELECT 1 FROM pg_roles WHERE rolname='coreanalytics_e7a2_voice_migrator' AND NOT rolcanlogin)
 OR NOT pg_has_role('coreanalytics_e7a2_voice_transfer_login','coreanalytics_e7a2_voice_migrator','MEMBER')
 OR pg_has_role('coreanalytics_app','coreanalytics_e7a2_voice_transfer_login','MEMBER')
 OR pg_has_role('coreanalytics_app','coreanalytics_e7a2_voice_migrator','MEMBER')
 OR has_table_privilege('coreanalytics_app','ca_identity.e7a2_voice_profile_candidate','INSERT')
 OR has_table_privilege('coreanalytics_app','ca_identity.e7a2_voice_sample_candidate','INSERT')
 OR has_table_privilege('coreanalytics_e7a2_voice_transfer_login','ca_identity.e7a2_voice_profile_candidate','INSERT')
 OR has_table_privilege('coreanalytics_e7a2_voice_transfer_login','ca_identity.e7a2_voice_sample_candidate','INSERT') THEN
   RAISE EXCEPTION 'STOP: privilege boundary failure'; END IF;
 SELECT count(*) INTO n FROM pg_hba_file_rules
 WHERE error IS NOT NULL;
 IF n <> 0 THEN RAISE EXCEPTION 'STOP: pg_hba_file_rules reports % parsing errors', n; END IF;
 IF NOT EXISTS (SELECT 1 FROM pg_hba_file_rules WHERE type='local' AND database @> ARRAY['coreanalytics_c1_test']::text[] AND user_name @> ARRAY['coreanalytics_e7a2_voice_transfer_login']::text[] AND auth_method='scram-sha-256')
 OR NOT EXISTS (SELECT 1 FROM pg_hba_file_rules WHERE type='host' AND database @> ARRAY['coreanalytics_c1_test']::text[] AND user_name @> ARRAY['coreanalytics_e7a2_voice_transfer_login']::text[] AND address='127.0.0.1' AND auth_method='scram-sha-256')
 OR NOT EXISTS (SELECT 1 FROM pg_hba_file_rules WHERE type='host' AND database @> ARRAY['all']::text[] AND user_name @> ARRAY['coreanalytics_e7a2_voice_transfer_login']::text[] AND address='all' AND auth_method='reject') THEN
   RAISE EXCEPTION 'STOP: missing restricted transfer-login HBA protection'; END IF;
 IF (SELECT count(*) FROM ca_identity.e7a2_voice_profile_candidate) <> 0 OR
    (SELECT count(*) FROM ca_identity.e7a2_voice_sample_candidate) <> 0 THEN
   RAISE EXCEPTION 'STOP: candidate tables no longer empty; inspect first'; END IF;
 RAISE NOTICE 'PASS: test-only transfer role, HBA guard and empty candidate tables';
END $$;
ROLLBACK;
SELECT 'E7-A2C12 ADMIN PREFLIGHT PASS; NO CHANGES' AS result;
