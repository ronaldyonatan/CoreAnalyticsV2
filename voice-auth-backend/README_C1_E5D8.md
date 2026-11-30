# C1-H3-E5-D8: isolated authorization barrier candidate

## Scope
- Two versioned SQL scripts create/undo **8** statement triggers protecting `ca_identity.user_group`, `user_group_member`, `group_menu_access` and `menu`.
- SQL migration accepts **only** databases named `coreanalytics_c1_test` or `coreanalytics_c1_staging`. It will refuse `coreanalytics`.
- The existing C1 `_authorize_locked()` implementation must hold a **shared** transaction advisory lock `(130014, 1)` *before* its row/session/permission checks. Verify this in the real working tree. Do not replace or overwrite the repository using an older ZIP.
- Role `coreanalytics_app` must retain no INSERT/UPDATE/DELETE on these four permission tables.

## Current status
- Previous D7H2 performed a rollback-only dry run on `coreanalytics`. That was successful but **does not install triggers**.
- These scripts are **not run**, untested against a standalone staging DB, and **not production-ready**.
- Write gates MUST remain OFF (`CORE_IDENTITY_PG_ENABLE_WRITES`, `CORE_IDENTITY_PG_MANAGEMENT_C1_WRITE`).

## Applying ONLY after creating and approving an isolated test DB
Execute SQL against `coreanalytics_c1_test`, **not** the live `coreanalytics` DB:

    docker exec -i postgres-db psql -U postgres -d coreanalytics_c1_test -v ON_ERROR_STOP=1 < voice-auth-backend/tools/c1_e5d8_preflight.sql
    docker exec -i postgres-db psql -U postgres -d coreanalytics_c1_test -v ON_ERROR_STOP=1 < voice-auth-backend/migrations/024_c1_authorization_barrier.sql

Rollback on the isolated DB:

    docker exec -i postgres-db psql -U postgres -d coreanalytics_c1_test -v ON_ERROR_STOP=1 < voice-auth-backend/migrations/024_c1_authorization_barrier_rollback.sql

DO NOT create a new DB by copying production data without an approved data-handling plan. A clean staging DB must contain schema and synthetic fixtures only.

## Acceptance criteria before actual cutover
1. Prove the real `_authorize_locked()` obtains shared lock with a valid synthetic session and granted permission.
2. In a separate connection, execute a revocation SQL statement. Confirm the trigger waits for the first transaction, then commits successfully.
3. Begin a fresh READ COMMITTED authorization transaction; verify revoked permission denies the operation. Repeat for grant, group status, membership, and menu status as applicable.
4. Test rollback and audit atomicity, timeouts/deadlocks, and explicit lock order.
5. Ensure **all** relevant permission-changing tables and procedures are covered. PostgreSQL superusers/DDL/disabled triggers can bypass the barrier.
6. Confirm legacy port 5001, dev 5011, Vite 5173, login, ownership and native Data Studio remain unaffected.
7. Review PostgreSQL isolation: tests in READ COMMITTED; REPEATABLE READ/SERIALIZABLE may require transaction retry / redesigned snapshots.
8. Operator approval is required before any permanent installation or controlled write.

## Source version warning
The latest `management_pg_write_repository.py` exists on the user's local Mac, with D7D shared-lock patch. The project source was not mounted in the artifact creation environment, so this package intentionally **does not** contain a replacement Python repository file.
