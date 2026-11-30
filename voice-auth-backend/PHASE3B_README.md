# Phase 3B — Identity PostgreSQL Repository (local, not wired)

This package adds **only new files**. It does not replace auth_service.py, session_security.py,
core_api_client.py, or the running Flask API. Do not set CORE_IDENTITY_PROVIDER=postgres yet.

## Install

From CoreAnalyticsV2 root, extract this ZIP. The Phase 3A preflight foundation remains unchanged.
Activate `~/CoreAnalytics-Migration/.venv` (contains psycopg 3), then:

```bash
cd ~/CoreAnalyticsV2/voice-auth-backend
PYTHONPATH=. python tools/phase3b_repository_smoke.py
```

The script prompts for the `coreanalytics_app` password; it only reads PostgreSQL.
It does not print account identifiers, email, password hashes or sessions.

## Scope

Repository methods: get_user_auth, get_user_access, record_login_failure/success,
add_login_log, create/validate/revoke_user_session.
Write methods require the explicit local environment variable
`CORE_IDENTITY_PG_ENABLE_WRITES=YES_LOCAL_ONLY`, plus `coreanalytics_app`.
Do not set it for the read-only smoke test.

## Deliberately deferred before wiring

- Verify exact BEAM `groups_json` / `menus_json` response shapes against existing tests.
- Preserve password reset service semantics and transactional throttle limits.
- Migrate voice login, user management, and /api/auth/session without crossing providers.
- Add isolated integration tests that roll back test writes; verify Argon2 and permissions.
- Review timezone of all imported SQL Server timestamps (stored without TZ).
- Review migrated session invalidation/rotation strategy before cutover.
- Do not enable in production; SQL Server BEAM continues to serve the current app.
