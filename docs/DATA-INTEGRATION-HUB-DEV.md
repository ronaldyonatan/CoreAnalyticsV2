# Data Integration & Transformation Hub — DEV delivery

Implementation extends the existing pipeline graph, Spark transformations,
Dispatcher, SQL leases, scheduler and job monitor. No Typesense server is deployed.
Migration 031 was reported installed by the operator (connection RPC and metrics
function present). The local trial server is `172.16.20.49:8108`; HTTP `/health`
was verified with the configured adapter. Its authenticated endpoint rejects a
dummy key, as expected. The real API key still needs Test Connection in the UI.
Patch `032_TYPESENSE_INTERNAL_HTTP_TRIAL_DEV.sql` is prepared but has not been
executed on the database in this session. Run it in COREANALYTICS before saving
an HTTP connection; it preserves the existing procedure body and ownership checks,
stores the prior definition, and permits plaintext only for that exact endpoint.
Do not rerun migration 031 on an installation where it is already installed.
If an earlier revision of 032 stopped with `TYPESENSE_RPC_HEADER_UNEXPECTED`,
reload the updated 032 file and run it again. That error preceded the deployment
transaction. The revised patch uses the shared header scanner and six read-only
SQL fixtures before altering the RPC; it accepts comments, BOM, whitespace,
mixed case and `PROC`/`PROCEDURE` without replacing the deployed body.

Previous local verification checkpoint: 142 tests passed across shared parsing/adapter
tests (14), backend regression/contracts (96), actual local Spark batch/integration
tests (12) and frontend graph/persistence tests (20). `npm run build` passed,
including release checks, TypeScript and Vite. Spark destination tests use a
simulated Typesense transport. Docker images and live database migration have not
been validated in this session.

## Setup

1. Review the audit in DATA-INTEGRATION-HUB-AUDIT.md. Stop dispatcher while
   installing metadata; do not discard queued jobs or existing data.
2. Run migrations/031A_INTEGRATION_HUB_PREFLIGHT_DEV.sql, then inspect hashes,
   both anchor flags and existing constraints. The guarded migration requires
   gateway backups to match current BI.dbo.spDashboard. If an anchor/backup
   guard rejects, preserve the error and review the deployed definition.
3. Run data-studio-backend/migrations/031_INTEGRATION_HUB_DEV.sql manually.
   It adds Typesense connection support, an external-run result table/function,
   and adapters around the deployed gateway/pipeline completion logic. It retains
   the deployed legacy Parquet completion block rather than substituting a stale
   full procedure. The one-time migration refuses an existing migration backup.
   After a trial run, 031B_INTEGRATION_HUB_VERIFY_DEV.sql inspects installed
   objects and execution counts without changing data.
   The revised installer normalizes only the leading procedure declaration,
   skipping comments/whitespace/BOM for both gateway and pipeline. Six SQL string
   fixtures validate this before DDL; the body is preserved. This corrects the
   reported Msg 2714 caused by CREATE surviving a commented header. The revised
   SQL still requires execution on the DEV server to establish success.
4. Configure the SAME absolute STUDIO_FILE_SOURCE_ROOT on backend and dispatcher.
   Default for local development is voice-auth-backend/storage/file-sources.
   STUDIO_FILE_UPLOAD_MAX_BYTES defaults to 20971520 (20 MiB).
   Backend and dispatcher must see this storage persistently for reusable files.
   Spark's existing staging volume must remain available to executors.
   Set STUDIO_FILE_SOURCE_SCHEDULING_ENABLED=true on the backend only after
   confirming that the dispatcher can read this persistent path. File scheduling
   is refused without this explicit storage-readiness setting.
5. Set STUDIO_TYPESENSE_ALLOWED_NETWORKS on backend AND dispatcher to the exact
   server CIDR(s). Empty means deny all. Hostname resolutions must all be inside
   the allowlist; loopback, metadata, link-local and reserved destinations remain
   blocked. HTTPS uses trusted certificates, explicit ports and timeouts.
   For an approved internal HTTP trial, also set
   `STUDIO_TYPESENSE_HTTP_ALLOWED_ENDPOINTS` to the exact private `IP:port`
   on backend AND dispatcher. Both the CIDR and endpoint checks must pass;
   this never enables HTTP for public hosts or automatic HTTPS downgrades.
   Local trial: `STUDIO_TYPESENSE_ALLOWED_NETWORKS=172.16.20.49/32` and
   `STUDIO_TYPESENSE_HTTP_ALLOWED_ENDPOINTS=172.16.20.49:8108` in
   `voice-auth-backend/.env`. Restart backend and the local dispatcher after
   editing it, and install patch 032 on the existing DEV database. In Connections
   use host `172.16.20.49`, port `8108`, and HTTPS off.
   The API key is sent without encryption in this explicit HTTP mode.
   Test Connection checks both `/health` and authenticated `/collections`;
   a successful health check alone does not validate the API key.
6. Restart backend, dispatcher and frontend as usual. Keep existing row-filter
   trial settings if that feature is still in use. The Spark image build context
   is now repository root; docker-compose.spark.yml and its Dockerfile-specific
   allowlist include only needed worker code and the shared integration package.

## UI workflow

### SQL Query for all SQL connections

`bash scripts/start_dataset_row_access_trial_dev.sh` now enables
`STUDIO_SQL_SCRIPT_ALL_CONNECTIONS_ENABLED=true` through the shared query
launcher. Active SQL Server/PostgreSQL connections with fresh edit authorization
can use preview, column discovery and query-dataset saving. Engine identity comes
from the authorized server connection catalog; Typesense/file sources are excluded.
The script opt-in, metadata readiness, PostgreSQL save flag, source account
privileges, CSRF and network policies still apply. The older fixed read-only
BI probe is separate and retains its single reviewed connection.

STORED ingestion needs the same all-connections flag on the ingest worker/driver.
`scripts/stored_dataset_worker.sh` defaults it on when the operator enables
`STUDIO_SQL_SCRIPT_DATASET_DEV_ENABLED=true`, and enables PostgreSQL script
ingestion unless explicitly disabled. Restart an existing worker after updating.
Custom worker launchers must also export `STUDIO_SQL_SCRIPT_ALL_CONNECTIONS_ENABLED=true`.
With that flag off, the older SQL Server/PostgreSQL connection-ID configuration
remains supported. Existing query metadata migration must already support the
requested dialect; no new SQL migration is introduced by this change.

### Remove a dataset from the catalog

Dataset → Overview → Hapus dari daftar archives DIRECT/STORED entries globally
from the dataset catalog. GET checks owner permission for the button; POST checks
CSRF, confirmation and fresh signed owner-only delete authority again. It does
not delete source documents/tables, Parquet files, dataset definitions, schedules,
row policies or existing chart references. Existing scheduled jobs can continue.
ETL output entries retain their separate Parquet storage action.

Archive markers persist in the backend's
`storage/dataset-catalog.sqlite3`, excluded from git. For containers/multiple
backend instances, set `STUDIO_DATASET_CATALOG_STATE_PATH` to the same absolute
persistent SQLite path and include it in backups. Losing/replacing this file
makes archived entries reappear; it does not lose dataset data. No SQL Server
migration is required. This is catalog archiving, not permission revocation.

### Typesense as a dataset source

Datasets → New dataset → choose a saved Typesense connection → Collection →
enter a name → Save dataset. Collection sources use Direct access only; SQL
queries, STORED ingestion and Typesense pipeline input are not enabled by this
reader. Existing ETL Typesense output remains available.

The reader uses the existing encrypted credential store, object access checks,
trusted dataset-scoped secret lookup, pinned HTTP/HTTPS transport and network
allowlists. The API key needs collection list/schema and documents:export read
permissions; Test Connection alone does not establish export permission.
The collection is represented in the existing metadata contract as logical
`source_schema=typesense`, `source_type=BASE TABLE`, `source_name=<collection>`.
No new SQL migration or Typesense collection/schema changes are required for
this reader on the installed dataset gateway.

This initial reader obtains a bounded JSONL export on every preview/filter-value
request: at most 4 MiB and 10,000 documents. Exceeding either limit fails the whole
read rather than returning a partial dataset. It presents up to 30 scalar columns
(including id); arrays, objects and dynamic wildcard definitions are omitted.
Trusted row policies use exact text comparison before UI filters, sorting,
distinct values and 50-row pagination. Missing/nontext policy columns fail closed.
Cells are truncated to 256 characters only after policy matching. Reads are live,
so document changes between pages can change results; this is not a transactional
snapshot. Larger collections need a separate paged/streaming reader design.

Restart the backend after updating the Python reader and refresh the frontend.
Local unit/route tests mock Typesense responses; successful authenticated export,
dataset persistence and shared-user browser trials still require the live server.
API reference: https://typesense.org/docs/29.0/api/documents.html#export-documents

Connections → New connection → Typesense: enter name, hostname, HTTPS port,
API key and timeout; test and save. The key is Fernet-encrypted with the existing
STUDIO_FERNET_KEY. Public connection lists never contain the plaintext key.

ETL & Pipelines → DataFlow → add Input File. Choose CSV/XLSX, header row,
encoding/delimiter or worksheet, then Upload & preview. Schema and types are
inferred from the full bounded input. Manual type changes require Upload &
preview again; values are validated before a source reference is accepted.
XLSX macros, external links, malformed archives and oversized expansions are
rejected. Formulas are not executed; only cached values are read. XLSX date
styles and ISO dates are recognized; unsupported custom Excel formats may need
an explicit string/type transformation. Source preview is at most 50 rows and
transformation preview currently permits at most 30 source columns, preserving
existing preview limits. Full file execution supports up to 200 source columns.

One-time uploads expire after 24 hours and cannot be scheduled. Reusable sources
persist and can be replaced through Ganti file if schema stays identical. A run
binds an immutable file generation; replacement does not change an already bound
run. Upload resources are owner-private in this initial delivery. Sharing a
pipeline alone does not grant another executor access to its owner's upload.

Reuse the existing select/rename, type conversion, filter, null expressions,
deduplication, validated calculations, join and mapping operations. Output Dataset
now offers destination selection. Parquet remains the backward-compatible
choice; Typesense uses a saved connection, collection, ID column, mappings,
write mode and batch size. Collection creation requires connection edit access;
auto schema is requested explicitly and per-document Typesense validation is
still applied. Full refresh clones the supported collection schema, writes a
versioned collection, then switches an alias only after every document succeeds.
Old/failed collections are not automatically deleted.

Save and run using the existing pipeline controls. Scheduled runs use the same
pinned version and dispatcher; only reusable file references are accepted. Run
history shows read/transformed/written/failed/rejected/uncertain/retry counts.
Durations and status use the existing run metadata. Errors retain bounded public
codes/counts, never input records, raw upstream errors, or API keys.

## Write and recovery semantics

JSONL requests are bounded by batch size and byte count. HTTP 200 is parsed per
document; only explicitly transient failed documents are retried with bounded
exponential backoff. Ambiguous transport/server failures are not blindly replayed.
Their counts are recorded as uncertain and the run fails. Full refresh does not
switch aliases when records are rejected/uncertain. Alias failures also fail the
run. Duplicate IDs in transformed output are rejected before writing.

External runs store a small immutable completion receipt plus SQL execution
metrics, not permanent analytical output rows or an output Dataset. Input and
transformation snapshots use existing temporary staging and are removed when the
run scope exits. Cancellation cannot undo documents already written to an external
service; inspect the receipt before retrying. Recovery of a completed receipt
registers the recorded outcome without replaying destination writes. A crashed
run without a receipt remains subject to the existing no-blind-recovery fence.

Run expired upload cleanup using the existing operational maintenance cadence:

```bash
.venv/bin/python scripts/cleanup_file_sources.py
```

Cleanup preserves reusable current generations and a 24-hour grace period for
superseded generations; expired one-time files receive a one-hour execution grace.
No separate scheduler service has been introduced.

## Incremental design (not implemented)

A future immutable destination config can add a typed watermark column and
last-successful checkpoint per pipeline/output. Capture the upper bound before
reading; apply lower/upper predicates and advance checkpoint only after all writes
succeed under a fenced run lease. Stable IDs make upsert repeatable. Delete sync
requires source tombstones/change tracking or an explicitly requested reconciliation
snapshot; absence of a row in an incremental window must never imply deletion.
CSV/XLSX replacements do not establish reliable change tracking. Initial delivery
makes no incremental-sync/delete-sync claim.

## Rollback plan

Do not drop existing tables or reset the working tree. Stop new external runs,
disable their existing schedules and wait for active runs to settle. Keep receipts
and studio.pipeline_destination_result for reconciliation. Restore the previous
application/worker code and reviewed previous gateway/pipeline definitions from
studio.integration_hub_backup only after checking current definitions still match
installed_definition and checking subsequent migrations. Restore gateway backup
tracking consistently. Widened connection constraints and new result tables may
remain as harmless additive metadata; do not narrow constraints while Typesense
connection rows exist. Do not delete an externally populated collection or change
aliases as part of an automatic rollback. No rollback script is executed here.

## Verification and remaining external checks

Local tests cover bounded CSV/XLSX parsing, type/encoding/header failures, hostile
workbooks, ownership, immutable replacement, upload expiration, source scheduling,
JSONL partial failures/selective retry, SSRF policies, and Spark file→Parquet and
file→simulated Typesense execution. Frontend graph persistence/compilation and
TypeScript checks cover backward-compatible graphs. Live SQL Server migration,
BEAM permissions, real Typesense TLS/collection creation and a browser trial with
production-like data are still required. SQL Server/PostgreSQL destination writers
were not present in the audited repository and are not advertised as implemented.

References: Typesense Documents API https://typesense.org/docs/29.0/api/documents.html;
Collections https://typesense.org/docs/29.0/api/collections.html;
Aliases https://typesense.org/docs/29.0/api/collection-alias.html.
