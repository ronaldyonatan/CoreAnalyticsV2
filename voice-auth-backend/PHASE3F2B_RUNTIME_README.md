# Phase 3F2B — Password Reset Runtime Adapter (LOCAL PREVIEW ONLY)

Changed: `app/services/identity_provider.py`, `app/services/auth_service.py`, `app/services/auth_api.py`, `app/services/identity_pg_repository.py`, `tools/phase3f2a_repository_contract_test.py`. Added: `tools/phase3f2b_runtime_contract_test.py`, this README. No other files included.

This patch routes Forgot Password request/verify/reset to PostgreSQL **only when** `CORE_IDENTITY_PASSWORD_PROVIDER=postgres` AND `CORE_IDENTITY_PG_ENABLE_WRITES=YES_LOCAL_ONLY` AND `CORE_IDENTITY_PG_RESET_ENABLED=YES_LOCAL_ONLY`. Default without the reset flag is HTTP 503 `PG_PASSWORD_RESET_DISABLED`. Voice enrollment remains blocked in PG preview. BEAM path remains as before when provider=beam.

For the preview, request and verify act only on `ca_phase3f_test`; reset apply also restricts the token owner to `ca_phase3f_test`. Unknown/other account request uses the generic public response. The SMTP helper sends a **real email** when the gate is enabled; configure your own inbox, `CORE_SMTP_*`, and verify actual delivery before tests. Reset will modify the test user's password and revoke its sessions. Never enable on production.

Before starting, back up the 5 overwritten files; review `git diff`. Run offline: `PYTHONPATH=. python tools/phase3f2b_runtime_contract_test.py`, `PYTHONPATH=. python tools/phase3f2a_repository_contract_test.py`, and previous phase contract tests. Restart only Flask localhost:5011 with the same PG env; **leave reset gate unset**. Check: `curl -sS -i -X POST http://127.0.0.1:5011/api/auth/forgot-password/request -H 'Content-Type: application/json' -d '{}'` => 503 `PG_PASSWORD_RESET_DISABLED`. Only after that may you enable the reset flag and perform a controlled test. Do not share OTP, reset tokens, DB credentials, SMTP credentials, cookies, or password hashes.

Risk remaining: static tests don't prove live DB privileges, SMTP delivery, rate-limit behavior, or reset replay. Dynamic tests on test account and security review must pass before broader rollout. The Phase 3F2A schema and application grants should be double-checked before opening the flag.
