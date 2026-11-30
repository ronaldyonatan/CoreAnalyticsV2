-- E6-B: candidate PostgreSQL read-model for ownership.
-- Do not apply to coreanalytics until full migration and security review.
\set ON_ERROR_STOP on
BEGIN;
DO $$ BEGIN
 IF current_database() <> 'coreanalytics_c1_test' THEN
  RAISE EXCEPTION 'E6-B refuses database %', current_database();
 END IF;
END $$;
CREATE SCHEMA IF NOT EXISTS ca_studio;
CREATE TABLE IF NOT EXISTS ca_studio.object_owner (
 object_type varchar(16) NOT NULL CHECK (object_type IN
 ('CONNECTION','DATASET','PIPELINE','SCHEDULE','CHART','DASHBOARD')),
 object_id uuid NOT NULL,
 owner_user_id uuid NOT NULL REFERENCES ca_identity.user_account(user_id),
 created_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY (object_type, object_id)
);
CREATE TABLE IF NOT EXISTS ca_studio.object_share (
 object_type varchar(16) NOT NULL,
 object_id uuid NOT NULL,
 principal_type varchar(5) NOT NULL CHECK (principal_type IN ('USER','GROUP')),
 principal_id uuid NOT NULL,
 access_role varchar(6) NOT NULL CHECK (access_role IN ('VIEWER','EDITOR')),
 PRIMARY KEY (object_type, object_id, principal_type, principal_id),
 FOREIGN KEY (object_type, object_id) REFERENCES ca_studio.object_owner(object_type, object_id)
 ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS ix_e6_object_share_principal
 ON ca_studio.object_share (principal_type, principal_id);
REVOKE ALL ON SCHEMA ca_studio FROM PUBLIC;
REVOKE ALL ON ALL TABLES IN SCHEMA ca_studio FROM PUBLIC;
GRANT USAGE ON SCHEMA ca_studio TO coreanalytics_app;
GRANT SELECT ON ca_studio.object_owner, ca_studio.object_share TO coreanalytics_app;
DO $$ BEGIN
 IF has_table_privilege('coreanalytics_app','ca_studio.object_owner','INSERT') OR
    has_table_privilege('coreanalytics_app','ca_studio.object_share','UPDATE') OR
    has_table_privilege('coreanalytics_app','ca_studio.object_owner','DELETE') THEN
  RAISE EXCEPTION 'E6-B: app role unexpectedly writable';
 END IF;
 RAISE NOTICE 'PASS: E6-B ownership read model created in isolated database';
END $$;
COMMIT;
