# Phase 3F2C — Controlled request rate-limit test

New files only; no backend source changes. Local Postgres trial Flask port **5011** only.

### Scope
- Test account: `ca_phase3f_test` only.
- First performs a gate check using a missing identifier (no email).
- Reads aggregate counts via restricted `coreanalytics_app`, verifies DB role read-only and that test account has **zero reset challenges in prior 15 minutes**.
- If the window is clean, after explicit confirmation, sends **four** HTTP requests; first three should create three rows and send **three real OTP emails**; fourth must **not** create another row, even though the public HTTP response stays generic.
- No password changes, OTP verification, reset token usage, or database writes outside the existing HTTP API. No secrets are displayed.

### Install and run
```
cd ~/CoreAnalyticsV2
unzip -o ~/Downloads/CoreAnalyticsV2-Phase3F2C-Rate-Limit.zip
cd voice-auth-backend
source ~/CoreAnalyticsV2/.venv/bin/activate
python tools/phase3f2c_rate_limit_http_test.py --live
```

Enable `CORE_IDENTITY_PG_RESET_ENABLED=YES_LOCAL_ONLY` **in the shell that starts Flask 5011**, restart that Flask only. Confirm `CORE_IDENTITY_PG_CHANGE_PASSWORD_ENABLED` is unset. No production/port 5001 changes.

The script asks for `coreanalytics_app` DB password interactively and an exact confirmation phrase. If it reports any recent challenge, stop and try again after the 15-minute window naturally clears. **Do not repeatedly run the live test.**

Afterward, disable PG reset in the Flask 5011 startup shell and restart Flask; check an empty request returns `503 PG_PASSWORD_RESET_DISABLED`.
