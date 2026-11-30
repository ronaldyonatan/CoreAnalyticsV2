-- E6-D3B: isolated test-only promotion marker. No active data changed here.
\set ON_ERROR_STOP on
BEGIN;
DO $$ BEGIN
 IF current_database() <> 'coreanalytics_c1_test' THEN RAISE EXCEPTION 'STOP: test database only'; END IF;
 IF to_regclass('ca_studio.e6d_owner_candidate') IS NULL THEN RAISE EXCEPTION 'STOP: migration 027 absent'; END IF;
END $$;
CREATE TABLE IF NOT EXISTS ca_studio.e6d_promotion_batch (
 snapshot_id uuid PRIMARY KEY REFERENCES ca_studio.e6c_snapshot(snapshot_id),
 promoted_at timestamptz NOT NULL DEFAULT now(),
 owner_count integer NOT NULL CHECK(owner_count=42),
 share_count integer NOT NULL CHECK(share_count=3),
 fixture_user_count integer NOT NULL CHECK(fixture_user_count=2),
 fixture_group_count integer NOT NULL CHECK(fixture_group_count=1)
);
REVOKE ALL ON ca_studio.e6d_promotion_batch FROM PUBLIC, coreanalytics_app;
COMMIT;
