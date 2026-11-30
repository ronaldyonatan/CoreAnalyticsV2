# Phase 3C — local password-login PostgreSQL preview

## Scope

This patch only routes **password login**, its **session creation/validation/logout**, and **user access** for the `/api/auth/session` endpoint to PostgreSQL when explicitly opted in. Existing BEAM provider remains default. **VOICE login stays BEAM** and existing BEAM sessions keep working. Do not deploy this preview to production.

Unported `/api/auth` routes (change/reset password, self-service voice operations) are blocked with 503 while preview enabled. Other application routes, including management, may still use BEAM; do not interpret this as a completed cutover. No Data Studio or front-end files changed.

## Files

- `app/services/identity_provider.py` (new): explicit feature gate and backend router.
- `app/services/auth_service.py` (modified): password authentication, its audit, and RBAC use selected backend.
- `app/services/session_security.py` (modified): PG sessions use `pg.` cookie prefix; BEAM sessions remain unchanged; hashing uses raw token (without prefix).
- `app/services/auth_api.py` (modified): `/api/auth/session` reads correct backend and unported `/api/auth` routes fail closed in preview.
- `tools/phase3c_provider_contract_test.py` (new): 5 tests without network writes.

## Prerequisites

- Previous Phase 3A database permissions applied; Phase 3B repository preview files installed (`app/services/identity_pg_repository.py`) and smoke test passed.
- PostgreSQL Docker locally reachable at `127.0.0.1:5433`, target `coreanalytics`, login `coreanalytics_app`.
- `psycopg` installed in the backend's Python environment; no production secrets in scripts.

## Safe tests

```bash
cd ~/CoreAnalyticsV2/voice-auth-backend
source ~/CoreAnalytics-Migration/.venv/bin/activate
PYTHONPATH=. python tools/phase3c_provider_contract_test.py
PYTHONPATH=. python tools/phase3b_repository_smoke.py
```

First verify normal BEAM mode remains default; start app as usual with `CORE_IDENTITY_PASSWORD_PROVIDER` unset.

Only in a separate **local dev backend** when you're ready for test writes:

```bash
export CORE_IDENTITY_PASSWORD_PROVIDER=postgres
export CORE_IDENTITY_PG_HOST=127.0.0.1
export CORE_IDENTITY_PG_PORT=5433
export CORE_IDENTITY_PG_DATABASE=coreanalytics
export CORE_IDENTITY_PG_USER=coreanalytics_app
export CORE_IDENTITY_PG_ENABLE_WRITES=YES_LOCAL_ONLY
# Prefer getpass or read -s to avoid password in shell history.
read -s 'CORE_IDENTITY_PG_PASSWORD?PostgreSQL app password: '; echo
export CORE_IDENTITY_PG_PASSWORD
```

Run your existing local Flask backend process in **the same shell** with the existing app launch command; do not start production containers. This feature flag enables writes, so **only test with a known valid account credential once**. Repeated incorrect logins increment `failed_login_count` and may lock accounts (threshold 3). Do not test production users or secrets on a shared backend. To revert new logins: `unset CORE_IDENTITY_PASSWORD_PROVIDER CORE_IDENTITY_PG_ENABLE_WRITES` and restart **local** backend.

## Limitations and safety

- Users/sessions come from the migration-time SQL Server backup; they may not match current active BEAM users.
- This is **not** a full authentication cutover. Password reset, password change, self-service voice profile, user/group management and full voice auth remain unported, and may need routing guards elsewhere.
- For local testing only. Preview does not include authenticated end-to-end integration testing or backend runtime execution against the user's environment.
- Python source was syntax-compiled and provider switch contract tests passed in isolation. Login/session/role grants and HTTP flows **must be verified in the user's local runtime**.
