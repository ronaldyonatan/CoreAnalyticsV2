\set ON_ERROR_STOP on
BEGIN;
DO $$ BEGIN
 IF current_database() <> 'coreanalytics_c1_test' THEN RAISE EXCEPTION 'E6-E1 TEST ONLY: wrong DB %', current_database(); END IF;
 IF to_regclass('ca_studio.e6c_snapshot') IS NULL OR to_regclass('ca_studio.object_owner') IS NULL THEN RAISE EXCEPTION 'Missing E6-C / E6-D prereqs'; END IF;
END $$;
CREATE TABLE ca_studio.e6e_connection_candidate (
 snapshot_id uuid NOT NULL REFERENCES ca_studio.e6c_snapshot(snapshot_id),
 connection_id uuid NOT NULL,
 connection_name varchar(150) NOT NULL,
 connection_type varchar(30) NOT NULL CHECK (connection_type IN ('SQLSERVER','POSTGRESQL','TYPESENSE')),
 server_host varchar(255) NOT NULL,
 server_port integer CHECK (server_port BETWEEN 1 AND 65535),
 database_name varchar(128) NOT NULL,
 auth_type varchar(30) NOT NULL,
 login_username varchar(255),
 encryption_key_version smallint,
 encrypt_transport boolean NOT NULL,
 trust_server_certificate boolean NOT NULL,
 connection_timeout_seconds integer NOT NULL CHECK (connection_timeout_seconds BETWEEN 1 AND 60),
 source_is_active boolean NOT NULL,
 created_by uuid NOT NULL,
 created_at timestamp NOT NULL,
 updated_by varchar(200),
 updated_at timestamp,
 credential_state varchar(24) NOT NULL DEFAULT 'REKEY_REQUIRED' CHECK (credential_state = 'REKEY_REQUIRED'),
 imported_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY (snapshot_id, connection_id)
);
REVOKE ALL ON ca_studio.e6e_connection_candidate FROM PUBLIC;
REVOKE ALL ON ca_studio.e6e_connection_candidate FROM coreanalytics_app;
COMMENT ON TABLE ca_studio.e6e_connection_candidate IS 'E6-E1 test-only nonsecret metadata, always rekey required; NOT a runtime connection provider';
COMMIT;
