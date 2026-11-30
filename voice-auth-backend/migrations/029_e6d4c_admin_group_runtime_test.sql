-- E6-D4C: isolated test DB ONLY. Publishes reconciled admin-group IDs for PG read provider.
\set ON_ERROR_STOP on
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '15s';
DO $$
BEGIN
 IF current_database() <> 'coreanalytics_c1_test' THEN
  RAISE EXCEPTION 'STOP: wrong DB';
 END IF;
 IF to_regclass('ca_studio.e6d_admin_group_candidate') IS NULL OR
    to_regclass('ca_studio.e6d_promotion_batch') IS NULL THEN
  RAISE EXCEPTION 'STOP: run E6-D1 and D3B first';
 END IF;
 IF (SELECT count(*) FROM ca_studio.e6d_promotion_batch) <> 1 THEN
  RAISE EXCEPTION 'STOP: expected exactly one promoted batch';
 END IF;
END $$;
CREATE TABLE IF NOT EXISTS ca_studio.object_admin_group (
 group_id uuid PRIMARY KEY REFERENCES ca_identity.user_group(group_id),
 configured_at timestamptz NOT NULL DEFAULT now()
);
REVOKE ALL ON ca_studio.object_admin_group FROM PUBLIC, coreanalytics_app;
-- Reject a second population or drift. Migration must be deliberate, not permissive.
DO $$
BEGIN
 IF EXISTS (SELECT 1 FROM ca_studio.object_admin_group) THEN
  RAISE EXCEPTION 'STOP: admin runtime mapping already populated; no overwrite';
 END IF;
 IF (SELECT count(*) FROM ca_studio.e6d_admin_group_candidate c
    JOIN ca_studio.e6d_promotion_batch b ON b.snapshot_id=c.snapshot_id) <> 1 THEN
  RAISE EXCEPTION 'STOP: expected exactly one configured admin group';
 END IF;
END $$;
INSERT INTO ca_studio.object_admin_group (group_id,configured_at)
SELECT c.group_id, COALESCE(c.configured_at,now())
FROM ca_studio.e6d_admin_group_candidate c
JOIN ca_studio.e6d_promotion_batch b ON b.snapshot_id=c.snapshot_id;
GRANT SELECT ON ca_studio.object_admin_group TO coreanalytics_app;
DO $$
BEGIN
 IF (SELECT count(*) FROM ca_studio.object_admin_group)<>1 THEN
  RAISE EXCEPTION 'STOP: runtime admin mapping not unique';
 END IF;
 IF has_table_privilege('coreanalytics_app','ca_studio.object_admin_group','INSERT') OR
    has_table_privilege('coreanalytics_app','ca_studio.object_admin_group','UPDATE') OR
    has_table_privilege('coreanalytics_app','ca_studio.object_admin_group','DELETE') THEN
  RAISE EXCEPTION 'STOP: application role has write privilege';
 END IF;
 RAISE NOTICE 'PASS: runtime admin mapping installed in isolated test DB';
END $$;
COMMIT;
