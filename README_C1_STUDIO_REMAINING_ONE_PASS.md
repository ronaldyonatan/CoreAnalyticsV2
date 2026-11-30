# CoreAnalyticsV2 C1 — One-Pass Remaining Metadata Snapshot

## Existing verified state (do not repeat)

- Database: PostgreSQL MAIN `coreanalytics`, schema `ca_studio` (13-table foundation prepared).
- Shadow imported: 8 CONNECTION + 13 DATASET + 8 PIPELINE + 3 CHART + 7 SCHEDULE + 2 DASHBOARD = **41 objects**.
- Signed ownership: 41 records total, including **3 shares** from the five additional modules. Existing Connection sharing count is 0.
- BEAM remains authoritative. `coreanalytics_app` remains fail-closed for `ca_studio`; Data Studio WRITE fence remains active.

## What this new *single* runner does

1. Prompts once for the `postgres` role password on `127.0.0.1:5433`.
2. Read-only checks the 13-table foundation, 41 shadow objects and ADMIN menu, and re-reads the five actor-visible BEAM catalogs and signed Ownership.
3. Gets the **latest** Pipeline (8), Chart (3), Dashboard (2) definitions via existing BEAM GET services; checks UUIDs, versions, known cross-references and secret-looking fields.
4. Captures **catalog snapshots only** for Dataset (13) and Schedule (7). These are **not** complete SQL dataset definitions, row access policies, active schedules, or job history.
5. Performs a private custom-format full `pg_dump` of MAIN and verifies the archive catalog **before** applying.
6. After typed consent, inserts precisely **33 versioned shadow JSONB documents** in `ca_studio.object_document` in one transaction, then re-reads and checks document parity.
7. Verifies that scheduler state remains empty, vault remains empty, provider and app role are unchanged, and outputs a redacted JSON report (counts/status/hashes only).

**Never** changes production/backend/frontend source, BEAM data, Identity, ownership, source credentials, any run/job/scheduler state, any native provider flag, or the Data Studio WRITE fence. Does **not** set import checkpoints to `validated=true` or claim global inventory completeness.

## One command

```bash
cd ~/CoreAnalyticsV2 && \
unzip -n ~/Downloads/C1-DataStudio-Remaining-One-Pass-MAIN.zip -d . && \
voice-auth-backend/.venv-local-full/bin/python \
  scripts/c1_studio_remaining_one_pass.py --apply
```

Type `IMPORT DATA STUDIO DEFINITIONS MAIN` only after reviewing the source read counts shown. Script aborts without writes on failed/unsupported contracts, missing dependencies, count/ownership change, version mismatch or missing required references. Do not rerun previously successful imports or the foundation migration.

The script imports the already-installed `scripts/c1_studio_next_modules_shadow_import.py`, which in turn imports the already-installed `scripts/c1_studio_connections_shadow_import.py`. It does not overwrite them. The backend environment (`voice-auth-backend/.env`) must already have working signed BEAM READ access, as demonstrated in the previous PASS.

Output report (private): `~/CoreAnalyticsV2-private-backups/c1-studio-one-pass/remaining_one_pass_*.json`. Database backups are private in `~/CoreAnalyticsV2-private-backups/c1-studio-native-next-modules/` (the existing verified backup helper writes there). **Never upload dumps, .env, connection details or unredacted metadata**.

## Boundaries remaining after this pass

The previous source bundle did not expose complete BEAM server-side contracts for query-script Dataset definitions, historical document revisions, scheduler history, row-access policies, file-source data, or credential rekey. Live native API switching must wait for explicit runtime repository mapping, permission enforcement, and tests. **This runner is a substantial metadata migration pass, not a complete backend/provider cutover**. Existing dashboards, menu permissions and voice features stay untouched.

## Local offline test

```bash
voice-auth-backend/.venv-local-full/bin/python scripts/c1_studio_remaining_one_pass.py --selftest
```

Only PostgreSQL is in Docker; do not run Flask/React in Docker for the local trial.
