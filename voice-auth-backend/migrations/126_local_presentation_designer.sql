-- Opt-in trial on Docker Desktop. Keep slide revisions outside the shared EA state.
BEGIN;
CREATE TABLE IF NOT EXISTS ca_studio.presentation_revision (
    deck_id uuid NOT NULL,
    revision integer NOT NULL CHECK (revision > 0),
    owner_id uuid NOT NULL,
    name text NOT NULL CHECK (length(name) BETWEEN 1 AND 120),
    slides jsonb NOT NULL CHECK (jsonb_typeof(slides)='array' AND jsonb_array_length(slides) BETWEEN 1 AND 60),
    created_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (deck_id, revision)
);
ALTER TABLE ca_studio.presentation_revision ADD COLUMN IF NOT EXISTS filter_settings jsonb;
CREATE INDEX IF NOT EXISTS presentation_revision_owner ON ca_studio.presentation_revision(owner_id,deck_id,revision DESC);
REVOKE ALL ON ca_studio.presentation_revision FROM PUBLIC;
GRANT SELECT, INSERT ON ca_studio.presentation_revision TO coreanalytics_app;
COMMIT;
