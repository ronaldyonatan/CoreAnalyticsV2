# E6-E4D3D1: Dormant dedicated database writer (TEST ONLY)

Adds a **NOLOGIN** `coreanalytics_connections_writer` role and a separate `ca_studio.e6e4d3d_write_test` SECURITY DEFINER function, using the exact body of existing 033 test write function with changed SQL name and `session_user` hard gate. Never grants writer membership to `coreanalytics_app`. This is a foundation, **not a working write HTTP endpoint**.

The new function accepts a claimed actor UUID; the dedicated writer login must ONLY be provisioned in a later phase after trusted session binding and CSRF integration. The role is NOLOGIN by default. Note: `session_user` is not a substitute for end-user authorization; never expose the privileged credential to frontend or general app connections.

Run from `~/CoreAnalyticsV2/voice-auth-backend`:

```bash
docker exec -i postgres-db psql -U postgres -d coreanalytics_c1_test -v ON_ERROR_STOP=1 < migrations/035_e6e4d3d1_dormant_writer_test.sql
docker exec -i postgres-db psql -U postgres -d coreanalytics_c1_test -v ON_ERROR_STOP=1 < tools/e6e4d3d1_verify_writer_boundary.sql
```

Rollback (only if the writer role has not been provisioned elsewhere): `migrations/035_e6e4d3d1_dormant_writer_test_rollback.sql`.

No changes to `server.py`, existing API, BEAM, frontend, or `.env`. No secrets, credentials or login role provisioning. Database test only.

**Important:** `e6e4b_write_test` remains denied to app. This package grants no direct table writes to app. The only way to call the new function as the dedicated writer in a future stage is to explicitly provision separate backend-only credentials under a later reviewed plan.
