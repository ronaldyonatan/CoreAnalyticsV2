# Dataset row access — DEV design draft

Status: an explicitly requested DEV activation trial is now prepared. Deployment
and authenticated gateway/database verification remain outstanding. Use
`docs/DATASET-ROW-ACCESS-ACTIVATION-DEV.md` and the separate TRIAL installer;
the older DRAFT installer still does not permit ENABLE/DISABLE actions.

## Verification checkpoint — 2026-11-16

Gateway success and pipeline source-protection status now reject ambiguous JSON
types. Derived-output lineage also requires an explicit boolean from its resolver;
missing status cannot authorize output access. No deployment flags were changed.

Local verification: 29 row-access backend tests and 28 dataset regression tests
passed using `.venv/bin/python`; all 3 draft UI tests and TypeScript build checks
passed. Follow-up verification used `data-studio-worker/.venv/bin/python`, which
has `pyarrow` and DuckDB: all 15 reader and 6 aggregate tests passed. Coverage
includes case, leading/trailing spaces, NULL exclusion, policy changes with a
cached artifact index, filtering before pagination/counts and aggregation.

Running-service HTTP checks returned frontend 200, unauthenticated draft GET 401,
and unauthenticated reader POST 403. These checks do not establish authenticated
gateway/database integration. The read-only preflight now checks the actual RPC
name `studio.spDatasetRowAccessRpc`. DEV gateway/database integration and the
release blockers below remain outstanding; no installer or activation was run.

## Goal

An authorized dataset reader may see only rows matching owner-configured policies,
such as HealthcareID in the set assigned to a user or their active groups. A
row policy supplements, rather than replaces, existing object access checks.

## Enforcement inventory

- DIRECT dataset preview and filter values: `studio_datasets_api.py` and the
  SQL Server/PostgreSQL connector query builders.
- STORED dataset preview: `studio_stored_preview.py`, `studio_parquet_outputs.py`
  and the private Parquet reader; policies must apply before pagination/counts.
- Chart query: direct chart builders and Parquet aggregate reader; policy must
  apply before grouping, filters, limits and chart interactions.
- Spark preview, pipeline bind/run and output access: inputs, execution identity,
  materialization and downstream sharing need policy propagation or a fail-closed
  block. An unrestricted materialized output can otherwise disclose source rows.
- Dataset query creation and connection browsing: an account allowed to query an
  unrestricted source connection can potentially bypass dataset-specific policy.
  Connection access and source database permissions remain separate controls.
- Legacy dashboards access their existing data paths and need independent review;
  do not claim that a Studio dataset policy applies to those screens.

## Required safety properties

Policies are resolved for the authenticated viewer on the server, never trusted
from the browser, and are enforced before data is returned or aggregated. A
policy lookup failure, missing column, unsupported type, or unprotected execution
path must fail closed for a protected dataset. Use parameterized values, validate
schema/types, audit modifications and test overlapping users/groups, deletion,
pagination, chart aggregation, caching, revocation and concurrent reads.

Existing owner, editor, viewer and admin privileges must be reconciled with row
policy semantics; neither ownership nor connection access alone guarantees row
isolation. Policy changes require a controlled owner/admin authorization model.
The confirmed rule is that a reader with dataset access and no matching user or
active-group configuration sees all rows, subject to ordinary screen filters.
Matching user and group values combine as a union and become a mandatory data
filter before pagination and aggregation. This includes the owner if configured.
Object sharing remains required. Gateway lookup errors still fail closed rather
than being treated as an absent configuration. Do not enable a partial policy as security.

The preview and aggregation prototypes restrict policy columns to text and have
feature-flagged policy resolution through the draft BEAM route. Case,
collation, whitespace, NULL, mixed types and decimal semantics must be made
consistent between SQL Server, PostgreSQL and Parquet before release; if a
type or collation cannot be enforced consistently it must be denied.

Pipeline outputs with a protected source are blocked in the prototype rather
than inheriting a partial policy. This guard still needs DEV integration tests.
Arbitrary SQL or another dataset referencing the same source can bypass a
dataset-only restriction. Source access controls, policy activation, and
end-to-end authorization tests remain release blockers.

Dataset details now has Overview, Data, and Data Access / PDP tabs. The catalog inspector offers Open dataset and Schedule actions. DIRECT/STORED datasets use the PDP editor; ETL outputs show an availability notice instead. Data embeds the existing preview, filters, sorting and pagination. Its full-width draft editor supports:
text column, USER/GROUP UUIDs, and one exact value per line. Loading and saving
use the owner-checked draft endpoint; saving includes the expected version and
always leaves enforcement disabled. The editor needs the draft metadata route
installed and STUDIO_DATASET_ROW_ACCESS_DRAFTS_ENABLED=true. If persistence is unavailable, local preview editing is allowed but saving is disabled. Unsaved changes are guarded when leaving the page. It does not provide
activation or a user/group directory. ETL output versions use pipeline access
and do not expose this dataset policy editor.

## Data and deployment

Store transactional rule metadata in CoreAnalytics through the established
signed BEAM gateway, subject to DEV preflight and a reviewed guarded migration.
Parquet remains the storage format for analytical data. Integrate with the
existing Dataset sharing UI after metadata and enforcement paths are ready.
