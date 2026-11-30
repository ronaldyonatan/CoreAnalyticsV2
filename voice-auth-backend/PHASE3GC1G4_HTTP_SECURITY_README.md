# Phase 3G-C1-G4 — Mocked HTTP Security Regression

This patch **adds one standalone test script**. No runtime/production code, database permissions or schema are changed.

Run from `~/CoreAnalyticsV2/voice-auth-backend`:

```bash
PYTHONPATH=. python tools/phase3gc1g4_http_security_test.py
```

The script registers the existing Management Blueprint into an isolated Flask app, mocks session/RBAC/database/write adapter, and exercises the **real existing CSRF verifier**. It tests all three C1 mutation endpoints with 8 scenarios each and an unmigrated mutation (25 cases total). It does not enable write flags on your server or use PostgreSQL credentials. In the success scenario only `_c1_call` is mocked; it never commits data.

Important: These tests show **route-level behavior under controlled mocks**; they do not establish real DB RBAC correctness, concurrency safety at commit, Vite browser integration, or safe production write enablement. Keep `CORE_IDENTITY_PG_MANAGEMENT_C1_WRITE` disabled.
