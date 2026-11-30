# E6-E4D1 — isolated authenticated Flask read-preview contract

**Scope:** additive-only, no existing files overwritten, no changes to `server.py`, BEAM remains default. The preview blueprint is **not registered** in production and therefore exposes no new endpoint until explicitly registered in an isolated test app. The test client deliberately mocks session service and PostgreSQL read provider; PASS is a contract test, **not live HTTP+DB integration**.

## Run
From `~/CoreAnalyticsV2/voice-auth-backend`:

```bash
PYTHONPATH=. python tools/e6e4d1_flask_security_contract_test.py
python -m py_compile app/routes/studio_connections_pg_http_preview.py
```

No SQL migrations. No secrets and no credential key required. The route is GET-only, requires `E6E4D1_HTTP_PREVIEW_ENABLED=YES_LOCAL_ONLY`, an approved local test DB, `STUDIO_CONNECTIONS_PG_PREVIEW_ENABLED=YES_LOCAL_ONLY`, and `E6E4D1_SNAPSHOT_ID` set to the reconciled snapshot UUID. Even with the flags set, `server.py` does **not** register it. Existing `studio_connections_api._principal()` supplies identity from authenticated server session plus Data Studio menu, never from request inputs.

## Not ready for deployment
This package does not implement trusted native write APIs. SQL function `e6e4b_write_test` still accepts caller-supplied actor UUID and is **test-only**. The next step is to design server-side identity binding and rework grants before exposing native mutation, followed by live HTTP+PostgreSQL tests. Do not turn these flags on in the running backend.
