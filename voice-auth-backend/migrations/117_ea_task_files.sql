\set ON_ERROR_STOP on
BEGIN;

-- Binary data stays out of the shared workspace JSON and its 8 MiB limit.
CREATE TABLE IF NOT EXISTS ca_ea.task_file (
    id uuid PRIMARY KEY,
    workspace_id text NOT NULL REFERENCES ca_ea.workspace(id) ON DELETE CASCADE,
    project_id text NOT NULL,
    task_id text NOT NULL,
    filename text NOT NULL CHECK (length(filename) BETWEEN 1 AND 180),
    contents bytea NOT NULL CHECK (octet_length(contents) BETWEEN 1 AND 10485760),
    uploaded_by uuid REFERENCES ca_identity.user_account(user_id) ON DELETE SET NULL,
    uploaded_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
REVOKE ALL ON ca_ea.task_file FROM PUBLIC;
GRANT SELECT, INSERT, DELETE ON ca_ea.task_file TO coreanalytics_app;
COMMIT;
