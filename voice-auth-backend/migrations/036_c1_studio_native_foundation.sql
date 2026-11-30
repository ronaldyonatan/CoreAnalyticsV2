-- C1 Data Studio Native: additive foundation, NOT a BEAM data import or live provider cutover.
-- Requires current_database() = 'coreanalytics'; run only via scripts/c1_studio_native_foundation_one_pass.py.
-- Does not install E6 test-only migrations 025-035. App role gets NO metadata table read/write privileges.
DO $$ BEGIN
    IF current_database() <> 'coreanalytics' THEN
        RAISE EXCEPTION 'C1_STUDIO_FOUNDATION_WRONG_DATABASE';
    END IF;
    IF to_regclass('ca_identity.user_account') IS NULL
       OR to_regclass('ca_identity.user_group') IS NULL THEN
        RAISE EXCEPTION 'C1_STUDIO_FOUNDATION_IDENTITY_MISSING';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_namespace WHERE nspname='ca_studio') THEN
        RAISE EXCEPTION 'C1_STUDIO_FOUNDATION_EXISTING_SCHEMA_REFUSED';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname='coreanalytics_app') THEN
        RAISE EXCEPTION 'C1_STUDIO_FOUNDATION_APP_ROLE_MISSING';
    END IF;
END $$;

CREATE SCHEMA ca_studio;
REVOKE ALL ON SCHEMA ca_studio FROM PUBLIC;

CREATE TABLE ca_studio.migration_control (
    component text PRIMARY KEY,
    version integer NOT NULL CHECK (version > 0),
    status text NOT NULL CHECK (status IN ('PREPARED','DATA_IMPORTED','VERIFIED','ACTIVE')),
    initialized_at timestamptz NOT NULL DEFAULT now(),
    activated_at timestamptz,
    CHECK (status <> 'ACTIVE' OR activated_at IS NOT NULL)
);
INSERT INTO ca_studio.migration_control (component,version,status)
VALUES ('c1_studio_native',1,'PREPARED');

-- Generic metadata identity; original IDs and ownership can be reconciled without re-keying.
CREATE TABLE ca_studio.object_catalog (
    object_type varchar(16) NOT NULL CHECK (object_type IN
        ('CONNECTION','DATASET','PIPELINE','SCHEDULE','CHART','DASHBOARD')),
    object_id uuid NOT NULL,
    object_name varchar(150) NOT NULL CHECK (length(btrim(object_name)) BETWEEN 1 AND 150),
    object_status varchar(24) NOT NULL DEFAULT 'DRAFT',
    current_version integer NOT NULL DEFAULT 1 CHECK (current_version > 0),
    created_by uuid REFERENCES ca_identity.user_account(user_id),
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (object_type, object_id)
);
CREATE INDEX ix_c1_catalog_type_name ON ca_studio.object_catalog(object_type, object_name);

-- Owner-specific controls: ADMIN global read; EDITOR granted edit/execute; owner controls delete/share.
-- The runtime authorization must preserve app/services/studio_object_access.py semantics.
CREATE TABLE ca_studio.object_owner (
    object_type varchar(16) NOT NULL,
    object_id uuid NOT NULL,
    owner_user_id uuid NOT NULL REFERENCES ca_identity.user_account(user_id),
    owner_since timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (object_type, object_id),
    FOREIGN KEY (object_type,object_id) REFERENCES ca_studio.object_catalog(object_type,object_id)
      ON DELETE CASCADE
);
CREATE INDEX ix_c1_owner_user ON ca_studio.object_owner(owner_user_id,object_type);

CREATE TABLE ca_studio.object_share (
    object_type varchar(16) NOT NULL,
    object_id uuid NOT NULL,
    principal_type varchar(5) NOT NULL CHECK (principal_type IN ('USER','GROUP')),
    principal_id uuid NOT NULL,
    access_role varchar(6) NOT NULL CHECK (access_role IN ('VIEWER','EDITOR')),
    granted_by uuid REFERENCES ca_identity.user_account(user_id),
    granted_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (object_type,object_id,principal_type,principal_id),
    FOREIGN KEY (object_type,object_id) REFERENCES ca_studio.object_owner(object_type,object_id)
      ON DELETE CASCADE
);
CREATE INDEX ix_c1_share_principal ON ca_studio.object_share(principal_type,principal_id);

CREATE TABLE ca_studio.object_admin_group (
    group_id uuid PRIMARY KEY REFERENCES ca_identity.user_group(group_id),
    configured_at timestamptz NOT NULL DEFAULT now()
);

-- Non-secret typed Connection metadata. Credential material is separate and inaccessible to app role.
CREATE TABLE ca_studio.connection_metadata (
    connection_id uuid PRIMARY KEY,
    object_type varchar(16) NOT NULL DEFAULT 'CONNECTION' CHECK (object_type='CONNECTION'),
    connector_type varchar(24) NOT NULL CHECK (connector_type IN ('sqlserver','postgresql','typesense')),
    server_host varchar(255) NOT NULL,
    server_port integer NOT NULL CHECK (server_port BETWEEN 1 AND 65535),
    database_name varchar(128) NOT NULL,
    login_username varchar(255),
    auth_type varchar(32),
    encrypt_transport boolean NOT NULL DEFAULT true,
    trust_server_certificate boolean NOT NULL DEFAULT false,
    connection_timeout_seconds integer NOT NULL DEFAULT 10 CHECK (connection_timeout_seconds BETWEEN 1 AND 60),
    is_active boolean NOT NULL DEFAULT false,
    credential_state varchar(24) NOT NULL DEFAULT 'REKEY_REQUIRED'
       CHECK (credential_state IN ('REKEY_REQUIRED','READY')),
    FOREIGN KEY (object_type,connection_id) REFERENCES ca_studio.object_catalog(object_type,object_id)
       ON DELETE CASCADE
);
CREATE TABLE ca_studio.connection_vault (
    connection_id uuid PRIMARY KEY REFERENCES ca_studio.connection_metadata(connection_id) ON DELETE CASCADE,
    key_version smallint NOT NULL CHECK (key_version > 0),
    nonce bytea NOT NULL CHECK (length(nonce) >= 12),
    ciphertext bytea NOT NULL CHECK (length(ciphertext) > 16),
    created_at timestamptz NOT NULL DEFAULT now()
);

-- Versioned documents are JSONB. Existing validation stays in the application.
CREATE TABLE ca_studio.object_document (
    object_type varchar(16) NOT NULL,
    object_id uuid NOT NULL,
    version integer NOT NULL CHECK (version > 0),
    document jsonb NOT NULL CHECK (jsonb_typeof(document)='object'),
    created_by uuid REFERENCES ca_identity.user_account(user_id),
    created_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (object_type, object_id, version),
    FOREIGN KEY (object_type,object_id) REFERENCES ca_studio.object_catalog(object_type,object_id)
       ON DELETE CASCADE
);

CREATE TABLE ca_studio.job_run (
    run_id uuid PRIMARY KEY,
    object_type varchar(16) NOT NULL CHECK (object_type IN ('DATASET','PIPELINE')),
    object_id uuid NOT NULL,
    requested_by uuid NOT NULL REFERENCES ca_identity.user_account(user_id),
    run_status varchar(20) NOT NULL CHECK (run_status IN
        ('QUEUED','RUNNING','SUCCEEDED','FAILED','CANCELLED')),
    request_id uuid,
    result_manifest jsonb,
    submitted_at timestamptz NOT NULL DEFAULT now(),
    started_at timestamptz,
    finished_at timestamptz,
    FOREIGN KEY (object_type,object_id) REFERENCES ca_studio.object_catalog(object_type,object_id)
);
CREATE INDEX ix_c1_job_object ON ca_studio.job_run(object_type,object_id,submitted_at DESC);

CREATE TABLE ca_studio.scheduler_state (
    schedule_id uuid PRIMARY KEY,
    object_type varchar(16) NOT NULL DEFAULT 'SCHEDULE' CHECK (object_type='SCHEDULE'),
    target_type varchar(16) NOT NULL CHECK (target_type IN ('DATASET','PIPELINE')),
    target_id uuid NOT NULL,
    schedule_definition jsonb NOT NULL CHECK (jsonb_typeof(schedule_definition)='object'),
    enabled boolean NOT NULL DEFAULT false,
    next_fire_at timestamptz,
    last_fire_at timestamptz,
    FOREIGN KEY (object_type,schedule_id) REFERENCES ca_studio.object_catalog(object_type,object_id),
    FOREIGN KEY (target_type,target_id) REFERENCES ca_studio.object_catalog(object_type,object_id)
);

CREATE TABLE ca_studio.row_access_policy (
    dataset_id uuid PRIMARY KEY,
    object_type varchar(16) NOT NULL DEFAULT 'DATASET' CHECK (object_type='DATASET'),
    version integer NOT NULL CHECK (version > 0),
    policy jsonb NOT NULL CHECK (jsonb_typeof(policy)='object'),
    enabled boolean NOT NULL DEFAULT false,
    updated_at timestamptz NOT NULL DEFAULT now(),
    FOREIGN KEY (object_type,dataset_id) REFERENCES ca_studio.object_catalog(object_type,object_id)
);

-- Data reconciliation reference without source credentials or historical session data.
CREATE TABLE ca_studio.import_checkpoint (
    batch_id uuid PRIMARY KEY,
    source_system varchar(30) NOT NULL CHECK (source_system IN ('BEAM','CORE_API')),
    source_snapshot_utc timestamptz,
    object_type varchar(16) NOT NULL,
    object_count integer NOT NULL CHECK (object_count >= 0),
    manifest_sha256 char(64) NOT NULL,
    imported_at timestamptz NOT NULL DEFAULT now(),
    validated boolean NOT NULL DEFAULT false
);

CREATE TABLE ca_studio.change_audit (
    audit_id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    actor_user_id uuid REFERENCES ca_identity.user_account(user_id),
    action varchar(32) NOT NULL,
    object_type varchar(16),
    object_id uuid,
    recorded_at timestamptz NOT NULL DEFAULT now(),
    result_code varchar(64) NOT NULL
);

-- Fail closed: there is NO application table SELECT/INSERT/UPDATE/DELETE/EXECUTE grant.
REVOKE ALL ON ALL TABLES IN SCHEMA ca_studio FROM PUBLIC, coreanalytics_app;
REVOKE ALL ON ALL SEQUENCES IN SCHEMA ca_studio FROM PUBLIC, coreanalytics_app;
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA ca_studio FROM PUBLIC, coreanalytics_app;
GRANT USAGE ON SCHEMA ca_studio TO coreanalytics_app;

DO $$ BEGIN
    IF has_table_privilege('coreanalytics_app','ca_studio.object_catalog','SELECT') OR
       has_table_privilege('coreanalytics_app','ca_studio.connection_vault','SELECT') OR
       has_table_privilege('coreanalytics_app','ca_studio.object_document','INSERT') OR
       has_table_privilege('coreanalytics_app','ca_studio.object_share','UPDATE') THEN
        RAISE EXCEPTION 'C1_STUDIO_FOUNDATION_UNSAFE_APP_PRIVILEGES';
    END IF;
END $$;
