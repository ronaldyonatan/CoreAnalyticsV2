# E6-D4D — Isolated native Ownership repository integration

Adds only `voice-auth-backend/tools/e6d4d_repository_integration.py`.

## Guardrails

- Targets only PostgreSQL `coreanalytics_c1_test` and `postgres-db`.
- Does not use BEAM or call a running Flask service.
- Uses application role `coreanalytics_app` for real repository reads.
- Creates *fresh, unrelated* active test identities, groups, ownership, and shares in the test database, then deletes them in `finally`.
- Explicit `--cleanup RUN_UUID` command if test is interrupted after setup. Capture the printed RUN ID; do not run concurrent tests or modify these fixtures manually.
- This is a committed temporary-fixture test, **not** a transaction rollback. Test database only; no credentials are placed in the fixture rows.
- Does not activate legacy E6-D3B inactive fixtures or change the main Identity database.

## Run

```bash
cd ~/CoreAnalyticsV2
unzip -n ~/Downloads/CoreAnalyticsV2-E6D4D-Repository-Integration.zip -d .
cd voice-auth-backend
python -m py_compile tools/e6d4d_repository_integration.py
CORE_IDENTITY_PG_DATABASE=coreanalytics_c1_test PYTHONPATH=. python tools/e6d4d_repository_integration.py
```

Other `CORE_IDENTITY_PG_*` credentials are loaded from `.env`; host must be loopback, port 5433, role `coreanalytics_app`. Database override is **only for the single command**, not `.env` or running backend.

## Coverage

Actual PostgreSQL read provider for owner, editor, viewer, admin, shared group editor; inactive actor, inactive-group recipient, outsider; GET sharing visibility; mutation denial. Uses UUID-configured admin group. Does not cover Flask HTTP session enforcement, `require_access()` operations, data-plane operations, or BEAM cutover. Not a production readiness sign-off.

## Interrupted test cleanup

```bash
CORE_IDENTITY_PG_DATABASE=coreanalytics_c1_test PYTHONPATH=. python tools/e6d4d_repository_integration.py --cleanup RUN_UUID_FROM_OUTPUT
```

Fixture cleanup is narrowly limited to deterministic IDs generated for the indicated run. If cleanup reports a failure, do not rerun before reviewing the DB state.
