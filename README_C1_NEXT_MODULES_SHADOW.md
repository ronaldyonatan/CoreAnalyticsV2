# C1 Data Studio — Next Five Modules: guarded metadata-only shadow import

Scope: CoreAnalyticsV2 on **Mac locally**, Docker container `postgres-db` for **PostgreSQL only**. Database `coreanalytics` / schema `ca_studio` (13-table foundation) with the existing 8 CONNECTION shadow records. **Do not run this against production unless the local MAIN target is explicitly intended**; this script writes only after typed approval and a full verified database backup.

## What this does

- Reads the actor-visible BEAM lists for 13 DATASET, 8 PIPELINE, 3 CHART, 7 SCHEDULE and 2 DASHBOARD records and performs signed `GET` Ownership checks for **every** object.
- Imports **only** catalog UUID, name, signed owner, existing user/group shares and optional creator. Nothing is guessed when Ownership is missing.
- Creates 5 import checkpoints (all **validated=false**, because actor visibility does not prove global completeness).
- Writes 33 inert `SHADOW_CATALOG_ONLY` entries and their ownership/sharing to PostgreSQL in **one transaction**, with an advisory lock.
- Requires the existing 8 Connections to remain dormant and retains app-role fail-closed permissions; performs full-format `pg_dump` plus archive validation **before** any write.
- Saves only minimal counts and SHA-256 manifest in a private 0600 JSON report. BEAM provider, Data Studio WRITE fence and frontend/backend source **remain unchanged**.

## What this deliberately does NOT do

- Does **not** migrate full Dataset definitions, SQL scripts, Pipeline graphs, Chart configurations, Dashboard documents, versions, scheduler definitions, run history, Parquet assets, row access rules, or source credentials.
- Does **not** activate, execute, schedule, or publish any source object, alter `ca_studio.migration_control` beyond PREPARED, or grant the application runtime access to `ca_studio` tables.
- Does **not** establish global catalog completeness; only the 33 records visible to ADMIN actor `ronald` as verified by BEAM.
- Does **not** switch any API/ownership provider. This data is *not* ready for live UI reads.

## Install + run

```bash
cd ~/CoreAnalyticsV2 && \
unzip -n ~/Downloads/C1-DataStudio-Five-Modules-Shadow-Catalog-MAIN.zip -d . && \
voice-auth-backend/.venv-local-full/bin/python scripts/c1_studio_next_modules_shadow_import.py --apply
```

Enter the `postgres` role password for `127.0.0.1:5433`, then type **exactly** `IMPORT FIVE MODULES SHADOW MAIN` if counts and scope are correct.

Do not rerun after PASS. Script refuses if any non-CONNECTION catalog objects already exist. Never share the `.dump` backup, backend `.env`, HMAC keys, or unredacted object metadata.

### Runtime requirements

- Existing `scripts/c1_studio_connections_shadow_import.py` and local Flask source with `studio_object_access.py`.
- Backend `.env` has functional BEAM READ access and the signed Ownership HMAC configuration. PostgreSQL `postgres` password is requested interactively and never stored in the script.
- `postgres-db` Docker container is running; Python 3.11 venv has `psycopg`, `python-dotenv` and other existing backend requirements.

If BEAM returns HTTP 500, counts differ from the previously verified 13/8/3/7/2, a name field is missing, or signed Ownership/permission checks fail: the script stops **before backup and database writes**. When counts differ, re-inventory BEAM and reconcile changes before importing, rather than relaxing the guard.

Offline validation (no database/network):

```bash
voice-auth-backend/.venv-local-full/bin/python scripts/c1_studio_next_modules_shadow_import.py --selftest
```

After a successful run the next technical step is full-definition migration (versioned datasets, graphs, charts, dashboard documents and schedule definitions) with explicit reference integrity checks; *then* a controlled native read-provider trial, preserving the legacy dashboards and menu/voice permissions.
