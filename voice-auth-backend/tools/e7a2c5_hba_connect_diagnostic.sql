\set ON_ERROR_STOP on
BEGIN READ ONLY;
DO $$
BEGIN
 IF current_database() <> 'coreanalytics_c1_test' THEN
   RAISE EXCEPTION 'Run only against coreanalytics_c1_test';
 END IF;
 IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='coreanalytics_e7a2_voice_transfer_login') THEN
   RAISE EXCEPTION 'Missing transfer role';
 END IF;
END $$;
\echo '=== E7-A2C5: HBA ORDER (review first matching rule; do NOT paste passwords) ==='
SELECT line_number, type,
       array_to_string(database, ',') AS databases,
       array_to_string(user_name, ',') AS users,
       COALESCE(address, '') AS address,
       COALESCE(netmask, '') AS netmask,
       auth_method, COALESCE(error, '') AS parse_error
FROM pg_hba_file_rules
ORDER BY line_number;
\echo '=== CONNECT permission sources (database ACL; no changes) ==='
SELECT d.datname,
       has_database_privilege('coreanalytics_e7a2_voice_transfer_login', d.oid, 'CONNECT') AS effective_connect,
       EXISTS (SELECT 1 FROM aclexplode(COALESCE(d.datacl, acldefault('d', d.datdba))) a WHERE a.grantee=0 AND a.privilege_type='CONNECT') AS public_connect,
       d.datacl IS NULL AS default_acl,
       COALESCE(array_to_string(d.datacl, ', '), '[default ACL]') AS db_acl
FROM pg_database d
WHERE d.datname IN ('coreanalytics','coreanalytics_c1_test')
ORDER BY d.datname;
\echo '=== Transfer role current state ==='
SELECT rolname, rolcanlogin, rolinherit, rolconnlimit,
       rolvaliduntil IS NOT NULL AS has_expiration,
       rolpassword IS NOT NULL AS password_is_configured
FROM pg_authid WHERE rolname = 'coreanalytics_e7a2_voice_transfer_login';
\echo '=== Role memberships for transfer login ==='
SELECT m.roleid::regrole AS granted_role, m.member::regrole AS member_role,
       m.admin_option
FROM pg_auth_members m
WHERE m.member = 'coreanalytics_e7a2_voice_transfer_login'::regrole;
ROLLBACK;
\echo 'RESULT: READ-ONLY HBA/CONNECT DIAGNOSTIC COMPLETE. No permissions changed.'
