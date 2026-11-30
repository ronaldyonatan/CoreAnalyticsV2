# Phase 3F2A — PostgreSQL Password Reset repository (prepared; NOT activated)

Only repository primitives are added. No Flask route or service flow is changed.
Current PostgreSQL preview continues to return HTTP 503 for all three forgot/reset routes.

## Tests (no database writes, no emails)

```bash
cd ~/CoreAnalyticsV2/voice-auth-backend
source ~/CoreAnalyticsV2/.venv/bin/activate
PYTHONPATH=. python tools/phase3f2a_repository_contract_test.py
PYTHONPATH=. python tools/phase3f1_change_password_contract_test.py
PYTHONPATH=. python tools/phase3c_provider_contract_test.py
PYTHONPATH=. python tools/phase3e_session_contract_test.py
```

## Design review before Phase 3F2B activation

* Token creation rate-limited per user 3/15 min; challenge age bounded to 5–30 min.
* OTP HMAC compared with constant-time comparison; max 5 failed attempts.
* Successful verify stores only reset-token digest, never raw reset token.
* Consuming a verified reset token updates password, consumes token, revokes sessions in one transaction.
* Only app role and local PostgreSQL are allowed; no new GRANTs or migrations.
* SMTP remains in the existing service; this patch DOES NOT connect SMTP to PostgreSQL.
* Need to verify allowed email for `ca_phase3f_test` before any live end-to-end test.
* Need to check SQL live transaction semantics and review any concurrency races before enabling.
* Password reset token design intentionally uses the currently migrated schema.
* No changes to BEAM, port 5001, or production.
