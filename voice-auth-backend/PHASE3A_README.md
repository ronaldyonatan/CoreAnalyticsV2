# CoreAnalyticsV2 Phase 3A — schema discovery foundation

## Scope

This is a safe **preflight-only** patch based on the uploaded 2026-11-17 `voice-auth-backend` archive. No Flask routes, BEAM calls, login/session handling, or production settings are changed. The existing `auth_service.py`, `session_security.py`, management endpoints, and voice flows currently depend on the BEAM `core_api` response contract. The PostgreSQL `ca_identity` CREATE TABLE definitions were not included in the uploaded ZIP, so a full replacement must not be guessed.

## Run (Mac host, Python venv with psycopg)

```bash
cd ~/CoreAnalyticsV2/voice-auth-backend
source ~/CoreAnalytics-Migration/.venv/bin/activate
PYTHONPATH=. python tools/phase3a_identity_preflight.py > ~/Desktop/phase3a_schema_report.txt
```

Use the **coreanalytics_app** password when prompted. Local connection defaults: `127.0.0.1:5433`, `coreanalytics`. You may override with `CORE_IDENTITY_PG_HOST`, `CORE_IDENTITY_PG_PORT`, `CORE_IDENTITY_PG_USER`, `CORE_IDENTITY_PG_PASSWORD`, `CORE_IDENTITY_PG_DATABASE` (connection is loopback-only and requires `coreanalytics_app`). The connection forces read-only SQL transactions, with a statement timeout. Report lists column names/types/nullability and aggregate counts, but no record values or hashes.

## What still must be verified before real cutover

- Exact column mapping and BEAM response shape (login, session create/validate/revoke, RBAC, password reset, voice)
- Argon2 verification and security-state updates; fail-closed behaviour
- `coreanalytics_app` least-privilege writes, sequence current values, test transactions
- Password reset secret and encrypted voice metadata compatibility
- Data freshness: current source backup is a **snapshot**, not current production identity state
- Secret-free tests, new sessions/logout and failure/lock flows; keep BEAM legacy dashboards untouched

Do not set `CORE_IDENTITY_PROVIDER=postgres` yet: no runtime cutover is implemented in this package.
