-- C1-H3-E5-D8 — Authorization barrier, candidate for isolated staging only.
-- DO NOT run on live coreanalytics before integration review and operator approval.
-- Requires PostgreSQL 16, table ownership/superuser, and shared reader lock (130014,1).
-- Atomic DDL. No application role grants. No modification of application data.
\set ON_ERROR_STOP on
BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '20s';
DO $$
DECLARE t text;
BEGIN
  IF current_database() NOT IN ('coreanalytics_c1_test', 'coreanalytics_c1_staging') THEN
    RAISE EXCEPTION 'STOP: Only dedicated C1 test/staging database accepted, got %', current_database();
  END IF;
  IF to_regprocedure('ca_identity.fn_c1_authorization_barrier()') IS NOT NULL THEN
    RAISE EXCEPTION 'STOP: Existing barrier function detected; inspect and review before rerun';
  END IF;
  FOREACH t IN ARRAY ARRAY['user_group','user_group_member','group_menu_access','menu'] LOOP
    IF to_regclass(format('ca_identity.%I',t)) IS NULL THEN
      RAISE EXCEPTION 'STOP: Missing ca_identity.%', t;
    END IF;
  END LOOP;
END $$;
CREATE FUNCTION ca_identity.fn_c1_authorization_barrier()
RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog AS $fn$
BEGIN
  PERFORM pg_catalog.pg_advisory_xact_lock(130014, 1);
  RETURN NULL; -- ignored for statement triggers
END;
$fn$;
DO $$
DECLARE t text; existing_trigger oid; existing_fn oid;
BEGIN
  FOREACH t IN ARRAY ARRAY['user_group','user_group_member','group_menu_access','menu'] LOOP
    SELECT oid INTO existing_trigger FROM pg_trigger
     WHERE tgrelid=format('ca_identity.%I',t)::regclass
       AND tgname='trg_c1_auth_write_barrier';
    IF existing_trigger IS NOT NULL THEN
      IF NOT EXISTS (
        SELECT 1 FROM pg_trigger pt
        WHERE pt.oid=existing_trigger
          AND pt.tgfoid='ca_identity.fn_c1_authorization_barrier()'::regprocedure
          AND pg_get_triggerdef(pt.oid) LIKE '%BEFORE INSERT OR DELETE OR UPDATE%'
          AND pg_get_triggerdef(pt.oid) LIKE '%FOR EACH STATEMENT%'
      ) THEN
        RAISE EXCEPTION 'STOP: Existing trigger definition differs on %',t;
      END IF;
    ELSE
      EXECUTE format('CREATE TRIGGER trg_c1_auth_write_barrier BEFORE INSERT OR UPDATE OR DELETE ON ca_identity.%I FOR EACH STATEMENT EXECUTE FUNCTION ca_identity.fn_c1_authorization_barrier()', t);
    END IF;
    existing_trigger := NULL;
    SELECT oid INTO existing_trigger FROM pg_trigger
     WHERE tgrelid=format('ca_identity.%I',t)::regclass
       AND tgname='trg_c1_auth_truncate_barrier';
    IF existing_trigger IS NOT NULL THEN
      IF NOT EXISTS (
        SELECT 1 FROM pg_trigger pt
         WHERE pt.oid=existing_trigger
           AND pt.tgfoid='ca_identity.fn_c1_authorization_barrier()'::regprocedure
           AND pg_get_triggerdef(pt.oid) LIKE '%BEFORE TRUNCATE%'
           AND pg_get_triggerdef(pt.oid) LIKE '%FOR EACH STATEMENT%'
      ) THEN
        RAISE EXCEPTION 'STOP: Existing truncate trigger differs on %',t;
      END IF;
    ELSE
      EXECUTE format('CREATE TRIGGER trg_c1_auth_truncate_barrier BEFORE TRUNCATE ON ca_identity.%I FOR EACH STATEMENT EXECUTE FUNCTION ca_identity.fn_c1_authorization_barrier()', t);
    END IF;
  END LOOP;
END $$;
DO $$
DECLARE n int;
BEGIN
  SELECT count(*) INTO n FROM pg_trigger pt JOIN pg_class c ON c.oid=pt.tgrelid
   JOIN pg_namespace ns ON ns.oid=c.relnamespace
   WHERE ns.nspname='ca_identity'
     AND c.relname=ANY(ARRAY['user_group','user_group_member','group_menu_access','menu'])
     AND pt.tgname IN ('trg_c1_auth_write_barrier','trg_c1_auth_truncate_barrier');
  IF n<>8 THEN RAISE EXCEPTION 'STOP: Expected 8 triggers, found %',n; END IF;
  RAISE NOTICE 'PASS: 8 barrier triggers verified';
END $$;
COMMIT;
