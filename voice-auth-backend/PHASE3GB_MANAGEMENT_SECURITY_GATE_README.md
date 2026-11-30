# Phase 3G-B Security Gate (PG opt-in preview)

This patch modifies only `app/routes/management_api.py` and adds this README and an isolated guard test. No database DDL, new grants, frontend/BEAM modification, or production change.

With `CORE_IDENTITY_PG_MANAGEMENT_READ_PROVIDER=postgres`, GET endpoints for User/Group Management require a valid `pg.` session cookie (validated using the existing session repository) and the corresponding `USER_MANAGEMENT` or `GROUP_MANAGEMENT` menu grant from existing PostgreSQL RBAC. Anonymous/invalid session returns HTTP 401; missing menu grant returns 403. Authorization lookup failure fails closed with 503. Unported GETs fail closed with 503.

All POST/PUT/PATCH operations return HTTP 503 `PG_MANAGEMENT_WRITE_DISABLED` after session validation, preventing legacy BEAM writes in the PostgreSQL preview. The permission `can_view` does not authorize mutations. Legacy is the default and the guard is inert when the PG preview flag is not enabled. This does not assert that legacy management already has an authentication guard.

## Install and test

Before overwriting, back up `app/routes/management_api.py` if changed since Phase 3G-B. Unzip ZIP at `~/CoreAnalyticsV2`. Then in `voice-auth-backend` with `.venv`:

    PYTHONPATH=. python tools/phase3gb_management_security_gate_test.py
    PYTHONPATH=. python tools/phase3gb_management_read_contract_test.py
    PYTHONPATH=. python tools/phase3gb_management_read_contract_test.py --live

The `--live` test requires your current PostgreSQL local credentials and read-provider opt-in. Restart ONLY Flask 5011 and keep it bound to `127.0.0.1`. Do not activate on 5001 or production.

## Anon HTTP test (prints no user data)

Run on a separate terminal after restarting Flask 5011:

    python -c 'import urllib.request,urllib.error,json; u="http://127.0.0.1:5011/api/management/users"; exec("try:\n r=urllib.request.urlopen(u,timeout=10); print(r.status)\nexcept urllib.error.HTTPError as e:\n print(e.code,json.load(e).get(\"code\"))")'

Expected: `401 SESSION_INVALID`. Test HTTP 200 with a real PG session for an account with the appropriate menu grant, and HTTP 403 with a valid PG session lacking that grant. Never publish cookies or credentials in test outputs.

## Rollback

Stop Flask 5011, unset `CORE_IDENTITY_PG_MANAGEMENT_READ_PROVIDER`, then restart it. The guard does not intercept requests in legacy mode.
