-- Shared user appearance; no change to identity, access, or authentication.
BEGIN;
CREATE TABLE IF NOT EXISTS ca_identity.user_avatar (
  user_id uuid PRIMARY KEY REFERENCES ca_identity.user_account(user_id) ON DELETE CASCADE,
  color varchar(7) NOT NULL CHECK (color ~ '^#[0-9A-Fa-f]{6}$'),
  png bytea CHECK (png IS NULL OR octet_length(png) <= 262144),
  updated_at timestamptz NOT NULL DEFAULT now()
);
REVOKE ALL ON ca_identity.user_avatar FROM PUBLIC;
GRANT SELECT, INSERT, UPDATE ON ca_identity.user_avatar TO coreanalytics_app;
DO $migration$
DECLARE definition text; updated text;
BEGIN
  SELECT pg_get_functiondef('ca_studio.c1_native_source_sharing(uuid,text,uuid,bigint,uuid,text,text)'::regprocedure) INTO definition;
  IF strpos(definition, '''owner_user_id'',owner_id') = 0 THEN
    updated := replace(definition, '''owner_name'',owner_name,''effective_role''', '''owner_user_id'',owner_id,''owner_name'',owner_name,''effective_role''');
    IF updated = definition THEN RAISE EXCEPTION 'Unexpected sharing function; avatar migration not applied'; END IF;
    EXECUTE updated;
  END IF;
END
$migration$;
COMMIT;
