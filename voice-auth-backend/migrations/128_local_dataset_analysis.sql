-- Docker Desktop trial. Store only the analysis definition, never result rows.
BEGIN;
CREATE TABLE IF NOT EXISTS ca_studio.saved_analysis (
    analysis_id uuid PRIMARY KEY,
    dataset_id uuid NOT NULL,
    kind text NOT NULL CHECK (kind IN ('stored','etl')),
    owner_id uuid NOT NULL REFERENCES ca_identity.user_account(user_id),
    title text NOT NULL CHECK (length(title) BETWEEN 1 AND 120),
    settings jsonb NOT NULL CHECK (jsonb_typeof(settings)='object'),
    revision integer NOT NULL DEFAULT 1 CHECK (revision>0),
    updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS saved_analysis_dataset ON ca_studio.saved_analysis(dataset_id,kind,owner_id);
CREATE TABLE IF NOT EXISTS ca_studio.analysis_viewer (
    analysis_id uuid NOT NULL REFERENCES ca_studio.saved_analysis(analysis_id) ON DELETE CASCADE,
    user_id uuid NOT NULL REFERENCES ca_identity.user_account(user_id),
    PRIMARY KEY (analysis_id,user_id)
);
REVOKE ALL ON ca_studio.saved_analysis, ca_studio.analysis_viewer FROM PUBLIC;
GRANT SELECT,INSERT,DELETE ON ca_studio.saved_analysis, ca_studio.analysis_viewer TO coreanalytics_app;
GRANT UPDATE (title,settings,revision,updated_at) ON ca_studio.saved_analysis TO coreanalytics_app;
COMMIT;
