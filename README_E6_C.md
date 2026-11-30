# E6-C: safe metadata snapshot / staging candidate

## Scope

- Adds **one isolated PostgreSQL staging table**, no live provider replacement, no `studio_connections.py` or API modification.
- Export **only five non-secret metadata sets** from SQL Server: 42 ownership, 3 sharing, 1 admin group, 8 connections, 13 datasets.
- Password ciphertext, encryption keys, RPC HMAC secrets, patient/Parquet data, audit and worker secrets are **not exported**.
- Connection hostnames, logins, UUIDs and metadata names are still sensitive: keep JSON local, chmod 600, never attach it in chat or commit it to git.
- Counts are checked against 2026-11-18 baseline. Refuse export/import on drift rather than silently losing new objects.
- Existing E6-B migration 025 must have completed on `coreanalytics_c1_test`. Existing Identity database has no copied users; this stage intentionally avoids foreign keys until identity reconciliation.

## Installation (from repository root)

```bash
cd ~/CoreAnalyticsV2
unzip -n ~/Downloads/CoreAnalyticsV2-E6C-Metadata-Stage-Candidate.zip -d .
cd voice-auth-backend
python -m py_compile tools/e6c_metadata_snapshot.py

docker exec -i postgres-db psql -U postgres -d coreanalytics_c1_test -v ON_ERROR_STOP=1 < migrations/026_e6c_metadata_stage.sql
```

## Export (local only, from Mac if Microsoft ODBC Driver + pyodbc configured)

Do not paste connection string into ChatGPT, the repository, or logs. Use an appropriate read-only SQL Server login. This program never executes a write SQL command. `E6C_SOURCE_SNAPSHOT_ISOLATION=1` is optional only when SQL Server database ALLOW_SNAPSHOT_ISOLATION is ON; otherwise default isolation is used and concurrent source edits could make a cross-table inconsistent snapshot (the script checks referential integrity and row counts, but not concurrent updates).

```bash
pip install pyodbc
# E6C_SQLSERVER_ODBC_CONNECTION_STRING must already be provided securely in the shell
python tools/e6c_metadata_snapshot.py --export ~/e6c_metadata_PRIVATE.json
```

If pyodbc or ODBC Driver is not installed, don't install blindly; ask for alternate PowerShell/SSMS export. Never transmit this private JSON to the assistant.

## Import into isolated staging ONLY

```bash
python tools/e6c_metadata_snapshot.py --import-snapshot ~/e6c_metadata_PRIVATE.json

docker exec -i postgres-db psql -U postgres -d coreanalytics_c1_test -v ON_ERROR_STOP=1 < tools/e6c_stage_verify.sql
```

The importer validates object keys, duplicate ownership, orphan sharing, dataset-connection integrity, exact columns, UUID creators, and row counts before touching database. Imported JSON is retained ONLY in `ca_studio.e6c_snapshot`, not in the live provider tables.

**No cutover**, no GRANT to app role, no credential decryption, no Identity write gates, and no dependency removal in this candidate. Later phases must reconcile `owner_user_id`/principal IDs with live PG Identity before replay, implement controlled connection-secret migration or credential re-entry, verify audit/ACL semantics, then promote in a transaction after explicit approval.

## Rollback staging

```bash
docker exec -i postgres-db psql -U postgres -d coreanalytics_c1_test -v ON_ERROR_STOP=1 < migrations/026_e6c_metadata_stage_rollback.sql
```

Rollback removes **only** `ca_studio.e6c_snapshot` and its contents; does not touch E6-B ownership tables or original SQL Server metadata.
