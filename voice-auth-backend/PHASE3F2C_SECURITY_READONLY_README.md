# Phase 3F2C — Read-only Security Baseline

This patch adds only a read-only audit tool and this README. **No application code is modified.** It is intended for the developer's isolated CoreAnalytics PostgreSQL `ca_identity` database and local Flask port 5011.

## Prerequisites

- Keep `CORE_IDENTITY_PG_RESET_ENABLED` **unset** on the Flask server (restart the Flask server after unsetting it). Keep Change Password disabled too.
- Flask local `127.0.0.1:5011` is running with `CORE_IDENTITY_PASSWORD_PROVIDER=postgres`, local PG port 5433, and the tested Phase 3F2B source.
- No production data is used. Only metadata for the disposable `ca_phase3f_test` account is queried.

## Run

```bash
cd ~/CoreAnalyticsV2/voice-auth-backend
source ~/CoreAnalyticsV2/.venv/bin/activate
PYTHONPATH=. python tools/phase3f2c_security_readonly_audit.py
```

The script asks for `coreanalytics_app` PostgreSQL password with terminal echo disabled. It does not save or display the password. You may split execution with `--http-only` or `--db-only`. Queries are performed through `identity_connect()` with database-side read-only transactions. HTTP requests submit empty bodies while the reset feature is disabled; these should return HTTP 503 `PG_PASSWORD_RESET_DISABLED` and must not create OTPs.

## Interpretation

- `PASS` means only that the gate remains closed and the test user's existing reset metadata has no detected structural inconsistencies.
- `REVIEW` means stop and inspect the non-secret output; do not issue an OTP or reset password yet.
- **NOT tested:** OTP expiry rejection, account-enumeration timing, 5-attempt lockout, 3-per-15-minute issuance, replay of a previously consumed *raw* reset token. Metadata does not prove those dynamic behaviors. Test those later on the disposable account using controlled, rate-limited, write-capable tests only.
- Do not send tokens, OTPs, password hashes, emails, cookies, or credentials in chat. Never disable database constraints to make a test pass.

This patch neither enables password reset nor modifies Flask, BEAM, or production systems.
