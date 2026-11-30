# Phase 3G-C1-B — Controlled HTTP integration (LOCAL PREVIEW ONLY)

This patch **changes only** `app/routes/management_api.py` and adds this README plus `tools/phase3gc1b_offline_test.py`. It requires the C1-A dormant repository already installed.

**Default behavior:** PostgreSQL management writes remain HTTP 503 `PG_MANAGEMENT_WRITE_DISABLED`. Legacy/BEAM path unchanged when `CORE_IDENTITY_PG_MANAGEMENT_READ_PROVIDER` is not postgres.

With *all* C1-A PG localhost gates, and a separate C1 CSRF secret, only three endpoints are eligible for write: PATCH `/api/management/users/<uuid>/profile`, PATCH `/api/management/users/<uuid>/status`, POST `/api/management/users/<uuid>/unlock`. The Management permission `USER_MANAGEMENT` is required, plus valid `pg.` session. All other PG mutations still return 503.

C1 uses strict request checks: Host `127.0.0.1:5011`, remote `127.0.0.1` or `::1`, Origin `http://127.0.0.1:5011`, custom `X-CA-C1-CSRF` header exactly matching the 32+ character secret configured in `CORE_IDENTITY_PG_MANAGEMENT_C1_CSRF_SECRET`. This is a controlled API preview; existing frontend does not automatically send the special header. **Never publish or expose this preview**; do not enable it in production or port 5001.

Offline tests (run from `~/CoreAnalyticsV2/voice-auth-backend`):

    PYTHONPATH=. python tools/phase3gc1b_offline_test.py
    PYTHONPATH=. python tools/phase3gb_management_security_gate_test.py

Do not run the previous `phase3gc1a_offline_test.py` unchanged after this patch: it explicitly asserts that the route has no PG-write integration (which is no longer true). C1-A's repository remains the same; its guard is still disabled unless explicitly enabled.

## Deliberately NOT performed / not proven

- No database grants (`coreanalytics_app` still lacks `user_account` and `user_session` UPDATE).
- No database writes or live HTTP test were run.
- No schema or menu permission changes.
- No CSRF integration into existing frontend.
- No production deployment.

Before testing writes: review the route diff, confirm the C1-A repository matches the installed version, establish a dedicated disposable local PG test account, investigate minimal **column-scoped** UPDATE privileges including row locking, check audit/session privileges, and verify unauthorized session revocation and rollback with integration tests. Keep all gates disabled until ready.
