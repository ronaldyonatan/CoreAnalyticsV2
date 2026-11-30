# CoreAnalyticsV2 — C1 Native PostgreSQL Read-Only Preview (Mac)

This is an actual CODE PATCH for CoreAnalyticsV2, **not a Codex prompt**. It contains NEW files only. It does NOT fully replace BEAM, migrate missing SQL Dataset definitions, copy history, rekey Connections, or enable Data Studio writes.

## One command

Stop any previously running C1 local Flask/Vite runner (Ctrl+C, **do not stop PostgreSQL**). Unzip this package into `~/CoreAnalyticsV2`, then run:

```bash
cd ~/CoreAnalyticsV2 && \
unzip -n ~/Downloads/C1-DataStudio-Native-Read-Preview-One-Pass-MAIN.zip -d . && \
voice-auth-backend/.venv-local-full/bin/python \
  scripts/c1_studio_final_native_one_pass.py --apply --local
```

At prompts enter two PostgreSQL passwords (`postgres`, `coreanalytics_app`; not printed or saved) and explicit confirmation:

`INSTALL READ ONLY C1 NATIVE PREVIEW MAIN`

The command runs: guarded MAIN preflight (41 objects / 33 documents, ownership, sharing, no vault) -> verified private `pg_dump` -> transactional install of isolated preview schema and security-definer function -> HMAC and least-privilege app-role checks -> localhost Flask/Vite launch and anonymous HTTP proxy smoke test. On a repeat run, it verifies installation/key compatibility and skips DDL.

Preview routes (not added to the production `server.py`; only registered in the new guarded Mac local runtime):

- `/voice-api/api/studio/native-preview/catalog/CONNECTION`
- `/voice-api/api/studio/native-preview/catalog/DATASET`
- `/voice-api/api/studio/native-preview/catalog/PIPELINE`
- `/voice-api/api/studio/native-preview/catalog/CHART`
- `/voice-api/api/studio/native-preview/catalog/SCHEDULE`
- `/voice-api/api/studio/native-preview/catalog/DASHBOARD`
- `/voice-api/api/studio/native-preview/catalog/PIPELINE/<uuid>`

The routes require a real authenticated backend session with DATA_STUDIO menu access. Actor identity is **never** accepted from browser input. PostgreSQL validates signed metadata requests and enforces active user, menu grant, owner/admin/share membership. No `postgres` role is used by Flask runtime. A signed request from a different role is rejected. Direct table access, `connection_vault`, and signing-key schema are inaccessible to `coreanalytics_app`. The `pgcrypto` extension is installed in `public` if needed; a compatible existing installation is required or the DDL transaction rolls back.

The response deliberately contains **metadata only** (name, ID, provenance, version, role), not connection host/credential, SQL script contents, pipeline definitions, or executable data. Everything is marked `preview_only=true`, `executable=false`. Catalog `current_version=1` is not represented as the BEAM source document version.

**NO cutover**: the existing API `/api/studio/...` continues using BEAM, the existing local write fence still denies Data Studio POST/PATCH/DELETE, and active production dashboards remain unchanged. Connection records remain inactive / `REKEY_REQUIRED` and `connection_vault` remains empty. Scheduler and ETL are not started.

## What is still blocked

- Full Dataset definitions/SQL scripts and scheduler configurations/history were not present in the already-imported BEAM LIST snapshots.
- Historical document versions were not migrated, except the latest Pipeline/Chart/Dashboard snapshot.
- 8 source Connections require authenticated rekey/test (no password copy from BEAM).
- Full pipeline execution, Parquet Reader, row-access engine, chart query/preview, Scheduler execution and Dashboard runtime parity are not yet proven; do not claim BEAM independence.

## Other modes

`--plan`: read-only preflight, reports readiness and whether preview is installed; no DDL.

`--apply`: installs/verifies native read-only preview without starting Flask/Vite.

`--selftest`: pure offline signature and package sanity check.

## Private files and rollback

Private backup, metadata-only report and private 0600 signing key:

`~/CoreAnalyticsV2-private-backups/c1-studio-native-preview/`

**Never upload the `.dump`, signing key, `.env`, or full application logs.** Stop local runner with Ctrl+C (PostgreSQL continues).

If you choose to uninstall the *preview only* later, first take another database backup and verify these objects match the exact package. In a controlled SQL session, the separately created entrypoint is `ca_studio.c1_native_preview_read(uuid,text,uuid,bigint,uuid,text)` and the isolated schema is `ca_studio_preview`; do not drop or recreate `ca_studio` or `ca_identity`. No auto-rollback script is provided because dropping objects automatically could affect other sessions. No existing migration 036 or importer is rerun.

## Known limits of this package

The source bundle was taken from the user's audit snapshot on 20 November 2026; it may differ from Mac's latest repository. The runner never overwrites `server.py`; it requires stable original blueprint names, then imports local current source when launching. If source has changed incompatibly, local startup fails safely and diagnostics remain in private logs. No access to user's Mac PostgreSQL/BEAM exists during creation, so actual DB integration status is determined by one-pass output, not offline tests.
