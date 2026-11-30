-- E6-D1 typed, test-only ownership reconciliation storage. No changes to active tables.
\set ON_ERROR_STOP on
BEGIN;
DO $$ BEGIN
 IF current_database() <> 'coreanalytics_c1_test' THEN
  RAISE EXCEPTION 'E6-D refuses non-test database %', current_database();
 END IF;
 IF to_regclass('ca_studio.e6c_snapshot') IS NULL OR
    to_regclass('ca_studio.object_owner') IS NULL OR
    to_regclass('ca_identity.user_account') IS NULL THEN
  RAISE EXCEPTION 'E6-B/C or Identity schema missing';
 END IF;
END $$;
CREATE TABLE IF NOT EXISTS ca_studio.e6d_owner_candidate (
 snapshot_id uuid NOT NULL REFERENCES ca_studio.e6c_snapshot(snapshot_id) ON DELETE CASCADE,
 object_type varchar(16) NOT NULL CHECK (object_type IN ('CONNECTION','DATASET','PIPELINE','SCHEDULE','CHART','DASHBOARD')),
 object_id uuid NOT NULL,
 owner_user_id uuid NOT NULL,
 created_at timestamptz,
 updated_at timestamptz,
 PRIMARY KEY (snapshot_id,object_type,object_id)
);
CREATE TABLE IF NOT EXISTS ca_studio.e6d_share_candidate (
 snapshot_id uuid NOT NULL,
 access_id uuid NOT NULL,
 object_type varchar(16) NOT NULL,
 object_id uuid NOT NULL,
 principal_type varchar(5) NOT NULL CHECK (principal_type IN ('USER','GROUP')),
 principal_id uuid NOT NULL,
 access_role varchar(6) NOT NULL CHECK (access_role IN ('EDITOR','VIEWER')),
 granted_by_user_id uuid NOT NULL,
 granted_at timestamptz,
 PRIMARY KEY (snapshot_id, access_id),
 UNIQUE (snapshot_id,object_type,object_id,principal_type,principal_id),
 FOREIGN KEY (snapshot_id,object_type,object_id)
 REFERENCES ca_studio.e6d_owner_candidate(snapshot_id,object_type,object_id) ON DELETE CASCADE
);
CREATE TABLE IF NOT EXISTS ca_studio.e6d_admin_group_candidate (
 snapshot_id uuid NOT NULL REFERENCES ca_studio.e6c_snapshot(snapshot_id) ON DELETE CASCADE,
 group_id uuid NOT NULL,
 configured_at timestamptz,
 PRIMARY KEY (snapshot_id,group_id)
);
-- No application runtime access: reconciliation tables are exclusively DBA-controlled.
REVOKE ALL ON ca_studio.e6d_owner_candidate, ca_studio.e6d_share_candidate,
 ca_studio.e6d_admin_group_candidate FROM PUBLIC, coreanalytics_app;
DO $$ BEGIN
 RAISE NOTICE 'PASS: E6-D typed reconciliation schema (test only)';
END $$;
COMMIT;
