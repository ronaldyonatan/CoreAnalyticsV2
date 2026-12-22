-- Descriptive references only. A mapping never grants data or EA access.
BEGIN;
CREATE TABLE IF NOT EXISTS ca_studio.lineage_kpi (
  kind text NOT NULL CHECK(kind IN ('stored','direct','etl')),
  dataset_id uuid NOT NULL,
  field text NOT NULL CHECK(length(field)<=256),
  kpi_id text NOT NULL CHECK(length(kpi_id) BETWEEN 1 AND 160),
  linked_by uuid NOT NULL,
  linked_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(kind,dataset_id,field,kpi_id)
);
REVOKE ALL ON ca_studio.lineage_kpi FROM PUBLIC;
GRANT SELECT,INSERT,DELETE ON ca_studio.lineage_kpi TO coreanalytics_app;
COMMIT;
