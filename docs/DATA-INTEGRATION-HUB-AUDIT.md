# Integration hub initial audit — 2026-11-16

The working tree contains extensive pre-existing modifications, including dataset
row filters, sharing, query ingestion and UI work. No reset/cleanup is used.
No repository AGENTS.md was found. Latest numbered migration is 030.

- API: voice-auth-backend/app/routes/studio_connections_api.py and
  studio_datasets_api.py; connector registry supports sqlserver/postgresql.
- Secrets: studio_connections._cipher uses existing STUDIO_FERNET_KEY; encrypted
  passwords are persisted through CoreStudioConnectionCreate/Update. Public list
  removes secret fields. Ownership is checked through studio_object_access.
- Graph: studio_graph_preview validates sources/nodes/outputs; batch bindings
  resolve credentials only after source authorization. Saved JSON never contains
  credentials. Spark batch execution already implements selection, rename, casts,
  filters, null expressions, deduplication, validated formulas and joins.
- Runtime: run_batch snapshots sources to temporary Parquet, executes graph, then
  batch_storage publishes every output permanently. External destinations need
  an explicit output contract and durable completion receipts, not fake datasets.
- Control plane: pipeline/version/run/output metadata uses migrations 006–012;
  Dispatcher claims existing SQL leases, fences retries and completes runs.
  Scheduler (021–023 and 030) enqueues existing pipeline runs. Reuse both.
- Uploads: no existing Excel/CSV upload source or retention/ownership implementation.
- Destinations: no Typesense adapter or external-destination completion contract.
- Database: connection type/auth CHECK constraints and gateway allowlists must
  be extended before storing Typesense credentials. Migration must be reviewed
  against deployed gateway; do not blindly replace the full spDashboard.

Implementation must keep legacy graphs and Parquet publication unchanged unless
an explicit destination is configured. Full refresh must publish its alias only
after every document succeeds. Uncertain write transport failures must not be
blindly retried; upsert requires stable explicit document IDs. Incremental deletes
and checkpoints need a later reviewed contract and must not be advertised as ready.
