-- Saved query text is sensitive metadata. Execution requires a separate
-- read-only source principal and is disabled in this migration.
CREATE TABLE ca_studio.dataset_query_definition (
    dataset_id uuid PRIMARY KEY REFERENCES ca_studio.dataset_source_binding(dataset_id),
    dialect text NOT NULL CHECK (dialect IN ('sqlserver','postgresql')),
    query_text text NOT NULL CHECK (length(query_text) BETWEEN 1 AND 32000),
    imported_at timestamptz NOT NULL DEFAULT now()
);
REVOKE ALL ON ca_studio.dataset_query_definition FROM PUBLIC, coreanalytics_app;
