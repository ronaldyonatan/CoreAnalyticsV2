\set ON_ERROR_STOP on
BEGIN;
DO $$ BEGIN
 IF current_database() <> 'coreanalytics_c1_test' THEN RAISE EXCEPTION 'TEST DB ONLY'; END IF;
 IF to_regclass('ca_studio.e6e4_connection_secret_test') IS NULL OR to_regclass('ca_studio.object_owner') IS NULL THEN
   RAISE EXCEPTION 'Missing migration 032 or Ownership'; END IF;
END $$;
CREATE TABLE ca_studio.e6e4b_connection_test (
 connection_id uuid PRIMARY KEY,
 connection_name varchar(150) NOT NULL CHECK (length(btrim(connection_name))>0),
 connection_type varchar(30) NOT NULL CHECK (connection_type IN ('SQLSERVER','POSTGRESQL','TYPESENSE')),
 server_host varchar(255) NOT NULL,
 server_port integer NOT NULL CHECK (server_port BETWEEN 1 AND 65535),
 database_name varchar(128) NOT NULL,
 auth_type varchar(30) NOT NULL,
 login_username varchar(255),
 is_active boolean NOT NULL DEFAULT false,
 credential_state varchar(24) NOT NULL DEFAULT 'READY' CHECK (credential_state IN ('READY','REKEY_REQUIRED')),
 created_at timestamptz NOT NULL DEFAULT now(),
 updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE ca_studio.e6e4b_audit_test (
 audit_id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
 connection_id uuid NOT NULL,
 actor_user_id uuid NOT NULL,
 operation varchar(16) NOT NULL CHECK (operation IN ('CREATE','UPDATE','DEACTIVATE','REKEY')),
 occurred_at timestamptz NOT NULL DEFAULT now()
);
REVOKE ALL ON ca_studio.e6e4b_connection_test, ca_studio.e6e4b_audit_test FROM PUBLIC,coreanalytics_app;
-- SECURITY DEFINER is deliberately test-only and not tied to HTTP or untrusted actor IDs.
CREATE FUNCTION ca_studio.e6e4b_write_test(
 p_actor uuid, p_action text, p_connection uuid,
 p_name text DEFAULT NULL, p_type text DEFAULT NULL, p_host text DEFAULT NULL,
 p_port integer DEFAULT NULL, p_database text DEFAULT NULL,
 p_auth text DEFAULT NULL, p_login text DEFAULT NULL,
 p_version smallint DEFAULT NULL, p_nonce bytea DEFAULT NULL,
 p_ciphertext bytea DEFAULT NULL
) RETURNS text LANGUAGE plpgsql SECURITY DEFINER
SET search_path=pg_catalog AS $$
DECLARE v_owner uuid; v_action text;
BEGIN
 IF current_database() <> 'coreanalytics_c1_test' OR session_user <> 'coreanalytics_app' THEN
   RAISE EXCEPTION 'E6E4B_NOT_APPROVED' USING ERRCODE='42501';
 END IF;
 v_action := upper(coalesce(p_action,''));
 IF v_action NOT IN ('CREATE','UPDATE','DEACTIVATE','REKEY') THEN RAISE EXCEPTION 'INVALID_ACTION'; END IF;
 IF NOT EXISTS (SELECT 1 FROM ca_identity.user_account WHERE user_id=p_actor AND is_active AND NOT is_locked) THEN
   RAISE EXCEPTION 'ACTOR_INACTIVE' USING ERRCODE='42501';
 END IF;
 IF v_action='CREATE' THEN
   IF p_name IS NULL OR btrim(p_name)='' OR p_type IS NULL OR p_host IS NULL OR p_port IS NULL OR p_database IS NULL OR p_auth IS NULL THEN
      RAISE EXCEPTION 'REQUIRED_METADATA_MISSING'; END IF;
   IF p_version IS NULL OR p_nonce IS NULL OR p_ciphertext IS NULL THEN RAISE EXCEPTION 'SECRET_REQUIRED'; END IF;
   INSERT INTO ca_studio.object_owner(object_type,object_id,owner_user_id)
      VALUES('CONNECTION',p_connection,p_actor);
   INSERT INTO ca_studio.e6e4b_connection_test(connection_id,connection_name,connection_type,server_host,server_port,database_name,auth_type,login_username,is_active)
      VALUES(p_connection,p_name,p_type,p_host,p_port,p_database,p_auth,p_login,false);
 ELSE
   SELECT owner_user_id INTO v_owner FROM ca_studio.object_owner
     WHERE object_type='CONNECTION' AND object_id=p_connection FOR UPDATE;
   IF v_owner IS NULL OR v_owner <> p_actor THEN RAISE EXCEPTION 'OWNER_REQUIRED' USING ERRCODE='42501'; END IF;
   IF NOT EXISTS (SELECT 1 FROM ca_studio.e6e4b_connection_test WHERE connection_id=p_connection) THEN
      RAISE EXCEPTION 'NOT_NATIVE_TEST_CONNECTION'; END IF;
   IF v_action='UPDATE' THEN
      UPDATE ca_studio.e6e4b_connection_test SET
        connection_name=coalesce(p_name,connection_name),
        server_host=coalesce(p_host,server_host),
        server_port=coalesce(p_port,server_port),
        database_name=coalesce(p_database,database_name),
        login_username=coalesce(p_login,login_username), updated_at=now()
      WHERE connection_id=p_connection;
   ELSIF v_action='DEACTIVATE' THEN
      UPDATE ca_studio.e6e4b_connection_test SET is_active=false,updated_at=now() WHERE connection_id=p_connection;
   END IF;
 END IF;
 IF v_action IN ('CREATE','REKEY') THEN
   IF p_version IS NULL OR p_version < 1 OR p_nonce IS NULL OR octet_length(p_nonce)<>12 OR
       p_ciphertext IS NULL OR octet_length(p_ciphertext)<17 THEN RAISE EXCEPTION 'INVALID_SECRET_ENVELOPE'; END IF;
   INSERT INTO ca_studio.e6e4_connection_secret_test(connection_id,key_version,algorithm,nonce,ciphertext,credential_state)
    VALUES(p_connection,p_version,'AES-256-GCM',p_nonce,p_ciphertext,'TEST_ONLY')
    ON CONFLICT(connection_id) DO UPDATE SET key_version=excluded.key_version,
       nonce=excluded.nonce,ciphertext=excluded.ciphertext,updated_at=now();
 END IF;
 INSERT INTO ca_studio.e6e4b_audit_test(connection_id,actor_user_id,operation)
   VALUES(p_connection,p_actor,v_action);
 RETURN 'OK';
END $$;
REVOKE ALL ON FUNCTION ca_studio.e6e4b_write_test(uuid,text,uuid,text,text,text,integer,text,text,text,smallint,bytea,bytea) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION ca_studio.e6e4b_write_test(uuid,text,uuid,text,text,text,integer,text,text,text,smallint,bytea,bytea) TO coreanalytics_app;
GRANT SELECT ON ca_studio.e6e4b_connection_test,ca_studio.e6e4b_audit_test TO coreanalytics_app;
COMMIT;
