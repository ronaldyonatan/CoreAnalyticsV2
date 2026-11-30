# E6-E4D3C — Isolated HTTP Write Authorization Contract

**Scope:** Adds only two Python files. Does not change `server.py`, does not apply DB migrations, does not enable production routes, does not grant write permissions. BEAM remains default and PostgreSQL test only.

## Install

From `~/CoreAnalyticsV2`:

```bash
unzip -n ~/Downloads/CoreAnalyticsV2-E6E4D3C-Write-Auth-Contract.zip -d .
cd voice-auth-backend
python -m py_compile app/routes/studio_connections_pg_write_contract.py tools/e6e4d3c_write_http_contract_test.py
PYTHONPATH=. python tools/e6e4d3c_write_http_contract_test.py
```

## Intended behavior

- Preview blueprint is **never registered in `server.py`**. An explicit isolated Flask test application must register it.
- Requires local-only flags and `coreanalytics_c1_test`. Default 503.
- `_principal()` obtains authenticated user from server session and checks Data Studio permission.
- `valid_csrf()` required for every mutation request.
- UUID actor supplied in query, JSON or headers is ignored/rejected, never trusted.
- Existing object changes require `OWNER` from PostgreSQL ownership READ provider. `EDITOR`, `VIEWER`, `ADMIN` cannot modify.
- No persistence function is called; success path returns 503 `PG_NATIVE_WRITE_EXECUTOR_NOT_PROVISIONED`.
- No secrets are echoed, caching disabled.

## Not yet implemented

Database executor, connector network/TLS policy checks, full payload schema validation, creation permission beyond Data Studio, write-specific DB identity, transactional authorization tied to DB write, HTTP E2E login. **Do not register this blueprint or grant EXECUTE to `coreanalytics_app`.**

## Existing SQL security

Keep migration `034` applied in test; `has_function_privilege('coreanalytics_app', ... , 'EXECUTE')` must remain false. The existing arbitrary-actor RPC is not safe to make public. A future write executor must have separate DB credentials and an authorization approach that cannot be bypassed by arbitrary actor UUIDs.
