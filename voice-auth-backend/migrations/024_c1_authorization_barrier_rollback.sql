-- C1-H3-E5-D8 rollback. Dedicated C1 staging/test databases only.
\set ON_ERROR_STOP on
BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '20s';
DO $$
DECLARE t text;
BEGIN
 IF current_database() NOT IN ('coreanalytics_c1_test','coreanalytics_c1_staging') THEN
    RAISE EXCEPTION 'STOP: Dedicated C1 test/staging DB required';
 END IF;
 FOREACH t IN ARRAY ARRAY['user_group','user_group_member','group_menu_access','menu'] LOOP
   IF to_regclass(format('ca_identity.%I',t)) IS NULL THEN
     RAISE EXCEPTION 'STOP: Missing table %',t;
   END IF;
   -- Never drop a trigger that was repurposed to a different function.
   IF EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid=format('ca_identity.%I',t)::regclass
               AND tgname IN ('trg_c1_auth_write_barrier','trg_c1_auth_truncate_barrier')
               AND tgfoid<>'ca_identity.fn_c1_authorization_barrier()'::regprocedure) THEN
     RAISE EXCEPTION 'STOP: Trigger ownership changed on %',t;
   END IF;
 END LOOP;
END $$;
DO $$
DECLARE t text;
BEGIN
 FOREACH t IN ARRAY ARRAY['user_group','user_group_member','group_menu_access','menu'] LOOP
    EXECUTE format('DROP TRIGGER IF EXISTS trg_c1_auth_write_barrier ON ca_identity.%I',t);
    EXECUTE format('DROP TRIGGER IF EXISTS trg_c1_auth_truncate_barrier ON ca_identity.%I',t);
 END LOOP;
END $$;
DROP FUNCTION IF EXISTS ca_identity.fn_c1_authorization_barrier();
COMMIT;
