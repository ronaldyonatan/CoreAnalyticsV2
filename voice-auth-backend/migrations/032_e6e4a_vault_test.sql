\set ON_ERROR_STOP on
BEGIN;
DO $$ BEGIN
  IF current_database() <> 'coreanalytics_c1_test' THEN
    RAISE EXCEPTION 'E6-E4A TEST ONLY: wrong database %', current_database();
  END IF;
  IF to_regclass('ca_studio.e6e_connection_candidate') IS NULL THEN
    RAISE EXCEPTION 'E6-E4A prerequisite migration 030 missing';
  END IF;
END $$;
CREATE TABLE ca_studio.e6e4_connection_secret_test (
  connection_id uuid PRIMARY KEY,
  object_type varchar(32) NOT NULL DEFAULT 'CONNECTION' CHECK (object_type = 'CONNECTION'),
  key_version smallint NOT NULL CHECK (key_version > 0),
  algorithm varchar(20) NOT NULL CHECK (algorithm = 'AES-256-GCM'),
  nonce bytea NOT NULL CHECK (octet_length(nonce) = 12),
  ciphertext bytea NOT NULL CHECK (octet_length(ciphertext) >= 17),
  credential_state varchar(20) NOT NULL DEFAULT 'TEST_ONLY' CHECK (credential_state = 'TEST_ONLY'),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT e6e4_secret_owner_fk FOREIGN KEY (object_type, connection_id) REFERENCES ca_studio.object_owner(object_type, object_id)
);
REVOKE ALL ON ca_studio.e6e4_connection_secret_test FROM PUBLIC;
REVOKE ALL ON ca_studio.e6e4_connection_secret_test FROM coreanalytics_app;
COMMENT ON TABLE ca_studio.e6e4_connection_secret_test IS 'E6-E4A vault candidate, no runtime provider or direct app access';
COMMIT;
