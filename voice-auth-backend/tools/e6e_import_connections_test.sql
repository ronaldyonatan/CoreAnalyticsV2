\set ON_ERROR_STOP on
\if :{?snapshot_id}
\else
 \echo 'STOP: supply -v snapshot_id=<UUID>'
 \quit 3
\endif
BEGIN;
SET LOCAL statement_timeout='10s';
SET LOCAL lock_timeout='3s';
SELECT pg_advisory_xact_lock(130016,1);
DO $$ BEGIN
 IF current_database() <> 'coreanalytics_c1_test' THEN RAISE EXCEPTION 'TEST ONLY: wrong database'; END IF;
 IF to_regclass('ca_studio.e6e_connection_candidate') IS NULL THEN RAISE EXCEPTION 'Run migration 030'; END IF;
END $$;
CREATE TEMP TABLE e6e_source ON COMMIT DROP AS
SELECT s.snapshot_id, c.* FROM ca_studio.e6c_snapshot s
CROSS JOIN LATERAL jsonb_to_recordset(s.payload->'connections') AS c(
 connection_id text, connection_name text, connection_type text, server_host text, server_port integer,
 database_name text, auth_type text, login_username text, encryption_key_version smallint,
 encrypt_transport boolean, trust_server_certificate boolean, connection_timeout_seconds integer,
 is_active boolean, created_by text, created_at timestamp, updated_by text, updated_at timestamp,
 has_encrypted_password integer)
WHERE s.snapshot_id=:'snapshot_id'::uuid;
DO $$ BEGIN
 IF (SELECT count(*) FROM e6e_source) <> 8 THEN RAISE EXCEPTION 'Expected exactly 8 source connections'; END IF;
 IF EXISTS (SELECT 1 FROM e6e_source WHERE has_encrypted_password IS DISTINCT FROM 1) THEN RAISE EXCEPTION 'Secret presence mismatch'; END IF;
 IF EXISTS (SELECT 1 FROM e6e_source WHERE upper(connection_type) NOT IN ('SQLSERVER','POSTGRESQL','TYPESENSE')) THEN RAISE EXCEPTION 'Unknown source connector type'; END IF;
 IF EXISTS (SELECT 1 FROM e6e_source WHERE created_by IS NULL OR created_by !~* '^[a-f0-9-]{36}$') THEN RAISE EXCEPTION 'Creator identifier invalid'; END IF;
 IF EXISTS (
  SELECT 1 FROM e6e_source x LEFT JOIN ca_studio.object_owner o
    ON o.object_type='CONNECTION' AND o.object_id=x.connection_id::uuid
  WHERE o.object_id IS NULL OR o.owner_user_id <> x.created_by::uuid
 ) THEN RAISE EXCEPTION 'Connection ownership missing or creator differs; stop for review'; END IF;
 IF EXISTS (SELECT 1 FROM ca_studio.e6e_connection_candidate) THEN RAISE EXCEPTION 'Candidate table not empty; refusing overwrite'; END IF;
END $$;
INSERT INTO ca_studio.e6e_connection_candidate (
 snapshot_id,connection_id,connection_name,connection_type,server_host,server_port,database_name,
 auth_type,login_username,encryption_key_version,encrypt_transport,trust_server_certificate,
 connection_timeout_seconds,source_is_active,created_by,created_at,updated_by,updated_at)
SELECT snapshot_id,connection_id::uuid,connection_name,upper(connection_type),server_host,server_port,database_name,
 auth_type,login_username,encryption_key_version,encrypt_transport,trust_server_certificate,
 connection_timeout_seconds,is_active,created_by::uuid,created_at,updated_by,updated_at
FROM e6e_source;
DO $$ BEGIN
 IF (SELECT count(*) FROM ca_studio.e6e_connection_candidate) <> 8 THEN RAISE EXCEPTION 'Import mismatch'; END IF;
 IF EXISTS (SELECT 1 FROM ca_studio.e6e_connection_candidate WHERE credential_state <> 'REKEY_REQUIRED') THEN RAISE EXCEPTION 'Unsafe credential status'; END IF;
 RAISE NOTICE 'PASS: 8 connection metadata candidates, all REKEY_REQUIRED, same connection UUIDs';
END $$;
COMMIT;
