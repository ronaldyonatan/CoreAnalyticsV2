\set ON_ERROR_STOP on
-- READ ONLY cluster-wide credential and connection gate audit. No secrets output.
BEGIN READ ONLY;
DO $$
BEGIN
 IF current_database() <> 'coreanalytics_c1_test' THEN
   RAISE EXCEPTION 'STOP: only coreanalytics_c1_test';
 END IF;
 IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='coreanalytics_e7a2_voice_transfer_login'
      AND rolcanlogin AND NOT rolinherit AND NOT rolsuper AND NOT rolcreaterole AND NOT rolcreatedb AND NOT rolreplication AND NOT rolbypassrls) THEN
   RAISE EXCEPTION 'STOP: dedicated login configuration unexpected';
 END IF;
 IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='coreanalytics_e7a2_voice_migrator' AND NOT rolcanlogin) THEN
   RAISE EXCEPTION 'STOP: migrator role missing or login enabled';
 END IF;
 IF NOT pg_has_role('coreanalytics_e7a2_voice_transfer_login','coreanalytics_e7a2_voice_migrator','MEMBER')
    OR pg_has_role('coreanalytics_app','coreanalytics_e7a2_voice_migrator','MEMBER')
    OR pg_has_role('coreanalytics_app','coreanalytics_e7a2_voice_transfer_login','MEMBER') THEN
   RAISE EXCEPTION 'STOP: migration role membership unsafe';
 END IF;
 IF has_table_privilege('coreanalytics_app','ca_identity.e7a2_voice_profile_candidate','INSERT')
    OR has_table_privilege('coreanalytics_app','ca_identity.e7a2_voice_sample_candidate','INSERT') THEN
   RAISE EXCEPTION 'STOP: application role has biometric INSERT';
 END IF;
 IF EXISTS (SELECT 1 FROM pg_hba_file_rules WHERE error IS NOT NULL) THEN
   RAISE EXCEPTION 'STOP: PostgreSQL pg_hba_file_rules contains parse errors';
 END IF;
 RAISE NOTICE 'PASS: isolated transfer membership and application write denial';
END $$;
-- IMPORTANT: all matching HBA rows are evaluated in order; review actual rules
-- on the PostgreSQL server privately before assigning any password.
SELECT type, auth_method, count(*)::integer AS rule_count
FROM pg_hba_file_rules
GROUP BY type, auth_method ORDER BY type, auth_method;
SELECT count(*) FILTER (WHERE auth_method='trust')::integer AS trust_rule_count,
       count(*) FILTER (WHERE auth_method IN ('md5','scram-sha-256','cert','peer'))::integer AS stronger_auth_rule_count,
       count(*) FILTER (WHERE type LIKE 'host%' AND auth_method='trust')::integer AS host_trust_rule_count
FROM pg_hba_file_rules;
SELECT datname, has_database_privilege('coreanalytics_e7a2_voice_transfer_login',oid,'CONNECT') AS transfer_login_can_connect
FROM pg_database WHERE datallowconn AND datname IN ('coreanalytics','coreanalytics_c1_test') ORDER BY datname;
SELECT (SELECT count(*) FROM ca_identity.e7a2_voice_profile_candidate) AS profiles,
       (SELECT count(*) FROM ca_identity.e7a2_voice_sample_candidate) AS samples;
ROLLBACK;
SELECT 'E7-A2C4 READ-ONLY PREFLIGHT COMPLETE — REVIEW HBA AND CONNECT SCOPE BEFORE PASSWORD' AS result;
