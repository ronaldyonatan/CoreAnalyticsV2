# CoreAnalyticsV2 — C1 Data Studio Connections Shadow Import (BEAM → PostgreSQL MAIN)

**Scope:** real but **non-live** import of **actor-visible Connections** catalog, primary ownership and sharing grants from the current read-only BEAM endpoints to the existing `coreanalytics.ca_studio` 13-table foundation. NO provider switch, no write-fence bypass, no Docker app containers.

## Why Connections first?

From source bundle `studio_native_sources_20261120T113512Z.zip`:

- `app/services/studio_connections.py` uses `core_api.list_studio_connections(user_id=...)` for BEAM catalog reads.
- `app/services/studio_object_access.py` uses a signed `GET` request for ownership, administrator status, and shares.
- `app/routes/studio_connections_api.py` exposes the existing frontend contract and restricts access to the Data Studio menu.
- The foundation prepared via `036_c1_studio_native_foundation.sql` contains `object_catalog`, `object_owner`, `object_share`, `object_admin_group`, `connection_metadata`, `connection_vault`, and `import_checkpoint`, among others.
- Existing experimental E6 PostgreSQL preview points at `coreanalytics_c1_test`, and does NOT work with this MAIN foundation. Do not flip E6 flags or overwrite its modules.

This importer uses the pre-existing signed BEAM **read** API. It does not use BEAM writes, does not write into SQL Server, and does not read/decrypt/copy Connection secrets. PostgreSQL rows always have `is_active=false` and `credential_state=REKEY_REQUIRED`; vault stays empty. SQL Server remains supported as a **source connector**.

**IMPORTANT limitation:** The BEAM catalog is read as active ADMIN user `ronald`, not through an independently proven database-wide inventory. The import checkpoint is deliberately `validated=false`, migration marker remains `PREPARED`, and runtime `coreanalytics_app` receives no SELECT/WRITE grants. This is a *shadow* snapshot, not a migration completion or cutover. If there are objects invisible to that user, they are not captured; full source counts must be reconciled separately before cutover. All SOURCE objects must be accessible via signed GET; a missing owner/share or unrecognized source record fails closed.

## How to run (one time)

Keep frontend and Flask backend as they are. Run in a new macOS Terminal using **only your already installed local Python**:

```bash
cd ~/CoreAnalyticsV2 && \
unzip -n ~/Downloads/C1-DataStudio-Connections-Shadow-Import-MAIN.zip -d . && \
voice-auth-backend/.venv-local-full/bin/python \
  scripts/c1_studio_connections_shadow_import.py --apply
```

The CLI will:

1. Ask for `postgres` password (local `127.0.0.1:5433` only, not logged).
2. Verify schema, 13 tables, `PREPARED` status, zero existing shadow records, disabled app grants, active MAIN `ronald` and ADMIN + DATA_STUDIO membership.
3. Load the existing `voice-auth-backend/.env` (if `python-dotenv` is available), and call the installed Core API client to read the current actor-visible BEAM connections and signed Ownership GET for each. It **does not** print hostnames, credentials, or object details. This requires the existing BEAM HMAC key and `STUDIO_OBJECT_ACCESS_BEAM_ENABLED=true`; it will never silently switch those controls on.
4. Validate the Connections/owners/shares and identity references and display aggregate counts only.
5. Ask for typed confirmation `IMPORT CONNECTIONS SHADOW MAIN`.
6. Perform a full private `pg_dump` backup through the existing `postgres-db` database container, confirm `PGDMP` header and `pg_restore -l` validation.
7. Insert catalog/ownership/shares and **disabled** connection metadata into PostgreSQL in one transaction, verify counts and fail-closed permissions, and write a PRIVATE redacted report.

If you only wish to inspect the source mapping **without a backup or any writes**, omit `--apply` (but it still reads BEAM). For offline safety/self-tests without any database or BEAM connection, use `--selftest`.

### Expected markers

```text
PASS_C1_STUDIO_SHADOW_FOUNDATION_PREFLIGHT
BEAM Connections visible to ADMIN actor: <count>
PASS_C1_STUDIO_CONNECTIONS_MAIN_BACKUP: <private path>
PASS_C1_STUDIO_CONNECTIONS_SHADOW_IMPORTED
PASS_C1_STUDIO_CONNECTIONS_OWNER_SHARES_COUNT
PASS_C1_STUDIO_CONNECTIONS_REKEY_AND_FAIL_CLOSED
```

**Once this script succeeds, do not rerun it**—existing shadow rows will cause a deliberate refusal. Report path: `~/CoreAnalyticsV2-private-backups/c1-studio-native-connections/connections_shadow_*.json`. It contains only counts, a digest, and a batch ID; you may inspect/share that report. **Never upload** `.dump` backups, `.env`, credentials or raw connection catalogs.

### Safety / failure conditions

- Any missing source permission, missing BEAM URL/HMAC config, unexpected source data type, orphan owner/user/group, duplicate Connection ID or grant, or database drift: **STOP, no metadata write**.
- Existing imported rows or an unexpected native status/permission: **STOP, no overwrite**.
- Backup failure: **STOP, no metadata write**.
- Transaction failure: rollback attempted automatically; database backup retained.
- Never modify frontend/backend source modules or existing identity schema, session data, SQL Server, BEAM API, Parquet storage or scheduler.
- This is ONE scoped real migration stage; full Data Studio migration still requires Dataset, Pipeline, Chart, Dashboard, Scheduler, historical versions, and data-plane connectors/ETL.

### No source overwrites

The ZIP contains **only two new files**: `scripts/c1_studio_connections_shadow_import.py` and this `README_C1_STUDIO_CONNECTIONS_SHADOW.md`. The existing 13-table schema, migrations, application services and local runners are untouched. If those two paths already exist, `unzip -n` will not overwrite; inspect before applying.
