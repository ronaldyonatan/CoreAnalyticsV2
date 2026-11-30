# Phase 3E — Authorization audit, read-only

This preview adds only `tools/phase3e_authorization_audit.py`. It makes no backend changes, no writes, and no HTTP login requests. It compares the PostgreSQL repository's `access.groups` and `access.menus` with independently computed effective membership and menu grants (`is_active`, `can_view`). It flags the known `/api/auth/session` `access_raw` response for contract review.

Run from `~/CoreAnalyticsV2/voice-auth-backend` with `source ~/CoreAnalyticsV2/.venv/bin/activate`:

```
PYTHONPATH=. python tools/phase3e_authorization_audit.py
```

Supply the PostgreSQL `coreanalytics_app` password when prompted. No account password is needed. If this audit passes, check frontend session restore behavior and normalize the response contract before cutover. Do not enable in production. Existing BEAM functions are untouched.
