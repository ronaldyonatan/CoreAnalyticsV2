\set ON_ERROR_STOP on
-- Run ONLY after interactive \password for the transfer role, from admin psql session.
BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '15s';
DO $$
DECLARE r record; exp timestamptz;
BEGIN
 IF current_database() <> 'coreanalytics_c1_test' OR session_user <> 'postgres' THEN
   RAISE EXCEPTION 'STOP: test DB and postgres admin required'; END IF;
 SELECT rolcanlogin, rolinherit, rolsuper, rolcreatedb, rolcreaterole, rolreplication, rolbypassrls
 INTO STRICT r FROM pg_roles WHERE rolname='coreanalytics_e7a2_voice_transfer_login';
 IF r.rolcanlogin OR r.rolinherit OR r.rolsuper OR r.rolcreatedb OR r.rolcreaterole OR r.rolreplication OR r.rolbypassrls THEN
   RAISE EXCEPTION 'STOP: unexpected transfer login role attributes'; END IF;
 IF NOT EXISTS (SELECT 1 FROM pg_authid WHERE rolname='coreanalytics_e7a2_voice_transfer_login' AND rolpassword LIKE 'SCRAM-SHA-256$%') THEN
   RAISE EXCEPTION 'STOP: password not provisioned as SCRAM-SHA-256'; END IF;
 IF NOT pg_has_role('coreanalytics_e7a2_voice_transfer_login','coreanalytics_e7a2_voice_migrator','MEMBER')
 OR pg_has_role('coreanalytics_app','coreanalytics_e7a2_voice_migrator','MEMBER')
 OR pg_has_role('coreanalytics_app','coreanalytics_e7a2_voice_transfer_login','MEMBER') THEN
   RAISE EXCEPTION 'STOP: role membership boundary changed'; END IF;
 -- Restrict the transfer account to one concurrent session and 24h password validity.
 exp := clock_timestamp() + interval '24 hours';
 EXECUTE format('ALTER ROLE coreanalytics_e7a2_voice_transfer_login LOGIN NOINHERIT CONNECTION LIMIT 1 VALID UNTIL %L', exp);
 RAISE NOTICE 'PASS: dedicated test transfer LOGIN enabled; password expires at %', exp;
END $$;
COMMIT;
SELECT rolname,rolcanlogin,rolinherit,rolconnlimit,rolvaliduntil
FROM pg_roles WHERE rolname='coreanalytics_e7a2_voice_transfer_login';
