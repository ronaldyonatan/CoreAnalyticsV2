\set ON_ERROR_STOP on
BEGIN;

CREATE SCHEMA IF NOT EXISTS ca_ea;
REVOKE ALL ON SCHEMA ca_ea FROM PUBLIC;
GRANT USAGE ON SCHEMA ca_ea TO coreanalytics_app;

CREATE TABLE IF NOT EXISTS ca_ea.workspace_member (
    user_id uuid PRIMARY KEY REFERENCES ca_identity.user_account(user_id) ON DELETE CASCADE,
    can_edit boolean NOT NULL DEFAULT false
);

CREATE TABLE IF NOT EXISTS ca_ea.workspace (
    id text PRIMARY KEY CHECK (id = 'enterprise'),
    revision integer NOT NULL CHECK (revision > 0),
    state jsonb NOT NULL CHECK (jsonb_typeof(state) = 'object'),
    updated_by uuid REFERENCES ca_identity.user_account(user_id) ON DELETE SET NULL,
    updated_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

-- Preserve the existing EA rollout scope. Do not derive access from the display name.
INSERT INTO ca_ea.workspace_member (user_id, can_edit)
SELECT user_id, true FROM ca_identity.user_account
WHERE user_id = '397ebb69-2aab-4bb0-89b6-731c1b95ab13'
ON CONFLICT (user_id) DO NOTHING;

GRANT SELECT ON ca_ea.workspace_member TO coreanalytics_app;
GRANT SELECT, INSERT, UPDATE ON ca_ea.workspace TO coreanalytics_app;

COMMIT;
