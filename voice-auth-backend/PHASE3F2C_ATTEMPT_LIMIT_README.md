# Phase 3F2C — Controlled OTP attempt limit

Adds only `tools/phase3f2c_attempt_limit_http_test.py` and this README; no source files modified.

Requires Flask 5011 localhost with `CORE_IDENTITY_PG_RESET_ENABLED=YES_LOCAL_ONLY`, PostgreSQL development, test account `ca_phase3f_test` with access to email. Run `python tools/phase3f2c_attempt_limit_http_test.py --live` in a separate terminal.

This sends ONE new OTP email and deliberately exhausts its five attempts. It needs an actual received OTP **entered privately** to ensure the five wrong codes are guaranteed wrong. Script does not modify passwords and never submits a password reset; no OTP/token/password is printed, serialized to a file, or shown in command history.

The reset request endpoint provides generic 200 even when rate-limited; if email does not arrive, do NOT run again repeatedly. Wait for window to clear; if unexpected status, stop, inspect server log and metadata. Previous challenge is revoked by new issuance. The test might be stopped by an expired OTP (10 min TTL), which should be reported as inconclusive rather than a pass.

Afterward disable the flag in the Flask terminal and RESTART Flask 5011; verify HTTP 503 disabled gate. Do not touch port 5001, BEAM or production.
