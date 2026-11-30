# C1-G3 — CSRF integration (preview only)

The patcher checks expected exact endpoint patterns before writing any file. It only modifies `voice-auth-backend/app/routes/management_api.py` and `voice-dashboard/src/management/UserManagement.tsx`, and creates `voice-dashboard/src/management/managementCsrf.ts`. It backs up both modified files as `*.bak_c1g3`. If any precondition differs it exits without modifications. It never changes DB, environment, HTTP write gate, or BEAM routes.

From project root:

```bash
python ~/Downloads/apply_c1g3.py
python ~/Downloads/apply_c1g3.py --apply
```

Alternatively extract this ZIP and use `python ~/CoreAnalyticsV2/tools/apply_c1g3.py` after checking the path. The default root is `~/CoreAnalyticsV2`.

Backend uses `valid_csrf()` (double-submit `core_csrf` cookie plus `X-CSRF-Token` and same-origin allowlist), retaining strict request host and remote loopback checks. Frontend sends the header on three C1 endpoints and requests credentials. It does **not** enable HTTP writes.

For Vite running on a distinct local origin, configure `CORE_ALLOWED_BROWSER_ORIGINS` explicitly for that single local origin; e.g. `http://127.0.0.1:5173` if accurate. A different hostname `localhost` vs `127.0.0.1` may prevent cookies from being sent; keep both on 127.0.0.1. Browser CORS/preflight settings must be checked separately; this patch does not configure CORS.

Validate:

```bash
cd ~/CoreAnalyticsV2/voice-auth-backend
python -m py_compile app/routes/management_api.py app/services/management_pg_authorization.py
cd ~/CoreAnalyticsV2/voice-dashboard
npm run build
```

Inspect diffs carefully, including any local changes. DO NOT enable `CORE_IDENTITY_PG_MANAGEMENT_C1_WRITE` until C1-G4 regression and C1-H controlled tests are complete.
