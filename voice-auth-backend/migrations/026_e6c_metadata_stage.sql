-- E6-C: isolated non-secret metadata staging; NEVER production.
\set ON_ERROR_STOP on
BEGIN;
DO $$ BEGIN
 IF current_database() <> 'coreanalytics_c1_test' THEN
  RAISE EXCEPTION 'E6-C test-only migration: wrong database %', current_database();
 END IF;
 IF to_regclass('ca_studio.object_owner') IS NULL OR to_regclass('ca_studio.object_share') IS NULL THEN
  RAISE EXCEPTION 'E6-B migration 025 required';
 END IF;
END $$;
CREATE TABLE IF NOT EXISTS ca_studio.e6c_snapshot (
 snapshot_id uuid PRIMARY KEY,
 collected_at_utc timestamptz NOT NULL,
 source_name text NOT NULL CHECK (source_name = 'CoreAnalytics'),
 payload jsonb NOT NULL,
 loaded_at_utc timestamptz NOT NULL DEFAULT now(),
 CHECK (jsonb_typeof(payload) = 'object'),
 CHECK (NOT (payload ? 'encrypted_password'))
);
REVOKE ALL ON ca_studio.e6c_snapshot FROM PUBLIC;
REVOKE ALL ON ca_studio.e6c_snapshot FROM coreanalytics_app;
COMMENT ON TABLE ca_studio.e6c_snapshot IS 'Test-only confidential metadata snapshot; no credentials and not a live Data Studio provider.';
COMMIT;
