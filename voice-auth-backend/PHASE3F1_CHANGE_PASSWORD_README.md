# Phase 3F1 — PostgreSQL Change Password (local opt-in only)

Only changed/new files are included in the patch. This is not a production release.

## Safeguards

- Default `beam` path retains original Core API behavior.
- With PG preview enabled, change-password is **disabled** unless `CORE_IDENTITY_PG_CHANGE_PASSWORD_ENABLED=YES_LOCAL_ONLY` is set in the **5011 Flask process** environment.
- Requires PG-prefixed authenticated browser session, same-origin CSRF token, and matching session username; verifies current password again via Argon2.
- Updates password only if previous hash still matches; invalidates all PG sessions in the **same SQL transaction**; clears browser cookies on success. A failure rolls back both updates.
- `/api/auth/forgot-password/*`, voice self-service, and non-ported identity routes remain disabled with 503 in PG preview.
- No `.env` changes, no DDL, no production modifications.

## Installation

```bash
cd ~/CoreAnalyticsV2
# Back up/commit local modifications before overwriting
unzip -o ~/Downloads/CoreAnalyticsV2-Phase3F1-PG-Change-Password.zip
cd voice-auth-backend
source ~/CoreAnalyticsV2/.venv/bin/activate
PYTHONPATH=. python tools/phase3f1_change_password_contract_test.py
PYTHONPATH=. python tools/phase3c_provider_contract_test.py
PYTHONPATH=. python tools/phase3e_session_contract_test.py
```

Re-start *only* local Flask port 5011 to load changes. Before enabling change-password, run the existing PG preview (all original PG environment variables). The 5011 service should return 503 `PG_PASSWORD_CHANGE_DISABLED` for password-change unless separately enabled.

## Testing on a disposable local test account ONLY

Set `export CORE_IDENTITY_PG_CHANGE_PASSWORD_ENABLED=YES_LOCAL_ONLY` **in the 5011 server Terminal** before starting Flask 5011. The operation changes a real local PG account password and invalidates all its PG sessions. Do **not** use a personal/admin account; no automated mutation script is included. Verify with a throwaway account, with `Origin: http://127.0.0.1:5011`, `X-CSRF-Token` equal to `core_csrf` cookie, and `core_session` cookie obtained through PG login. JSON body contains `username`, `current_password`, `new_password`.

For rollback, stop 5011, `unset CORE_IDENTITY_PG_CHANGE_PASSWORD_ENABLED`, and restart 5011. Password changes already committed are **not** undone by disabling the feature. Do not run this on production or shared accounts.

## Known limitation

This patch is Phase 3F1 only. Forgot Password / OTP / Reset Password, SMTP delivery and frontend button behavior are **not** implemented or tested in PG preview. Check PG column-level UPDATE permissions on `ca_identity.user_account.password_hash`, `failed_login_count`, `updated_at` and `ca_identity.user_session.revoked_at`, `revoked_reason` before live testing.
