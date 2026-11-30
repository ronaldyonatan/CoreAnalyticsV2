# E6-E4D2 — Isolated Flask Test Client → Real PostgreSQL

Adds **one** test script, no source modifications, no database migrations, no production route registration.

Dependencies: previously installed E6-E3 script, E6-E4D1 blueprint, migrations 029–031, snapshot E6-E1, `docker` container `postgres-db`, `.env` local PG credentials. Script reuses the tested E6-E3 synthetic fixture setup and cleanup.

## Run (Mac, test database only)

```bash
cd ~/CoreAnalyticsV2/voice-auth-backend
python -m py_compile tools/e6e4d2_live_http_pg_integration.py
CORE_IDENTITY_PG_DATABASE=coreanalytics_c1_test PYTHONPATH=. python tools/e6e4d2_live_http_pg_integration.py
```

## Recovery on interruption

The script prints an exact `--cleanup <RUN_UUID>` command. Cleanup deletes **only** the synthetic IDs for that run. Do not use arbitrary IDs.

## Boundaries

- Flask test client exercises actual blueprint and PostgreSQL repository without mocking the repository or SQL.
- `current_session` and `get_user_access_profile` are **mocked** to inject synthetic identities and Data Studio permissions. Thus this is **not** proof of actual login/session lifecycle, nor a live externally served HTTP endpoint.
- One synthetic Connection plus users/groups/shares is temporarily committed in `coreanalytics_c1_test`, then deleted in `finally`.
- Only new file: `tools/e6e4d2_live_http_pg_integration.py`.
- Existing imported 8 candidate connections and all credentials remain unchanged. BEAM remains the default.
- The script fails closed for wrong DB/host/user/port. It requires local `docker exec` admin SQL access only for test fixture setup and cleanup.
- App blueprint is not registered in `server.py` and its route remains GET-only.
