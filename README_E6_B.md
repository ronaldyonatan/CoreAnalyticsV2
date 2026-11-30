# E6-B Ownership PostgreSQL read-model candidate

## Scope and guarantees

This ZIP contains **new files only** and a fail-closed installer which makes one narrowly scoped change to the existing `app/services/studio_object_access.py` **only if its SHA-256 hash matches the uploaded reviewed source**. Creates a backup before changing it. The existing BEAM behavior remains the default. Connections and all frontend files are unchanged.

## Install safely (Mac project root)

```bash
cd ~/CoreAnalyticsV2
unzip -n ~/Downloads/CoreAnalyticsV2-E6B-Ownership-PG-Candidate.zip -d .
cd voice-auth-backend
python tools/install_e6b_ownership.py
PYTHONPATH=. python tools/e6_ownership_contract_test.py
python -m py_compile app/services/studio_object_access.py app/services/studio_object_access_pg_read.py
```

If installer reports `STOP`, **do not force an overwrite**. Supply the latest local source for a revised patch. No restart is needed; do not enable the PG provider yet.

## Optional isolated database migration: not a live cutover

The SQL is guarded to run on `coreanalytics_c1_test` only. The DB test already has the Identity schema; no ownership rows are copied.

```bash
docker exec -i postgres-db psql -U postgres -d coreanalytics_c1_test -v ON_ERROR_STOP=1 < migrations/025_e6_ownership_pg_candidate.sql
```

Rollback (drops E6 ownership tables and **any test data in them**):

```bash
docker exec -i postgres-db psql -U postgres -d coreanalytics_c1_test -v ON_ERROR_STOP=1 < migrations/025_e6_ownership_pg_candidate_rollback.sql
```

## Opt-in guards

`STUDIO_OBJECT_ACCESS_PROVIDER=postgres` opts in to the new READ provider. `STUDIO_OBJECT_ACCESS_PG_READ_ENABLED=YES_LOCAL_ONLY` is also required; this candidate requires Identity PG DB `coreanalytics_c1_test`, localhost port 5433 and role `coreanalytics_app`. Mutations (`REGISTER`, `GRANT`, `REVOKE`) are always blocked in PG mode. No BEAM fallback on PG read failures. **Never set those flags on the running application** until data reconciliation and runtime smoke tests are complete.

## Next required inputs to complete BEAM removal

- SQL Server ownership schema and `studio.spObjectAccessRpc` contract, plus verified export/mapping of owners, shares, object IDs and active users/groups.
- Connection metadata SQL Server schema/procedures, all downstream ConnectionID consumers, encryption-key/version and secret rotation requirements.
- Verify group `ADMIN` semantics, including precedence if an administrator also has an explicit share; exact existing SQL behavior must take precedence over this provisional test model.
- Full runtime and integration tests: GET/CHECK, page filtering, owner sharing operations, CSRF, pagination, revocation, group status, failure handling.

This is a **candidate foundation**, not a completed native Ownership migration. Identity write gates remain OFF, legacy dashboards and BEAM remain unchanged.
