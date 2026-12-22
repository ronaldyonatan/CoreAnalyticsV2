-- Docker Desktop only. Native users and SaaS users never share reset codes.
BEGIN;
CREATE TABLE IF NOT EXISTS ca_saas.account_recovery (
    account_id uuid PRIMARY KEY REFERENCES ca_saas.account(id) ON DELETE CASCADE,
    requested_at timestamptz NOT NULL DEFAULT now(),
    challenge bytea,
    guesses integer NOT NULL DEFAULT 0,
    token_hash bytea,
    expires_at timestamptz NOT NULL
);
REVOKE ALL ON ca_saas.account_recovery FROM PUBLIC, coreanalytics_pipeline_worker;
GRANT SELECT, INSERT, UPDATE, DELETE ON ca_saas.account_recovery TO coreanalytics_app;
COMMIT;
