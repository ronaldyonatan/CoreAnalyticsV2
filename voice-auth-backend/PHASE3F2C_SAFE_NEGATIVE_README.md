# Phase 3F2C — Safe negative HTTP subset

Adds **only a new test script**. There are no modifications to existing backend files, no database migrations, and no environment edits.

## Scope

Tests on **127.0.0.1:5011** when the local PostgreSQL reset gate is **enabled**:

- Blank identifier is rejected (400 `IDENTIFIER_REQUIRED`).
- OTP for a random nonexistent user is rejected (400 `RESET_CODE_INVALID`).
- Fabricated reset token is rejected (410 `RESET_TOKEN_INVALID`, or related invalid token code).
- Request for a random nonexistent user returns a generic accepted response (200 `RESET_REQUEST_ACCEPTED`), with no challenge created or SMTP email expected.

**NOT tested:** Genuine consumed-token replay, expired OTP, verification attempt cap, request rate limit. These require separate, stateful test scenarios. The fake token test is **not** genuine replay testing.

## Prerequisites

- Existing Phase 3F2B files are installed and contract tests have passed.
- Flask PG preview server runs on localhost port 5011 with `CORE_IDENTITY_PASSWORD_PROVIDER=postgres`, `CORE_IDENTITY_PG_ENABLE_WRITES=YES_LOCAL_ONLY`, and `CORE_IDENTITY_PG_RESET_ENABLED=YES_LOCAL_ONLY` set in the Flask **server terminal**. Keep Change Password gate disabled.
- Only perform these tests in the local development environment. Do not use production.

## Run

After stopping the existing Flask process with Ctrl+C in its terminal:

```
export CORE_IDENTITY_PG_RESET_ENABLED=YES_LOCAL_ONLY
unset CORE_IDENTITY_PG_CHANGE_PASSWORD_ENABLED
PYTHONPATH=. python - <<'PY'
from server import app
app.run(host='127.0.0.1', port=5011, debug=False, use_reloader=False)
PY
```

In a second terminal:

```
python tools/phase3f2c_safe_negative_http_test.py --live
```

Expected: four PASS lines and `RESULT: PASS (safe negative HTTP subset; genuine replay, TTL, rate limit NOT tested)`.

**Important:** No real user, OTP, or token is supplied. No OTP email should be generated. The random unknown-user request is an anti-enumeration spot-check, **not a full timing/side-channel audit**.

After testing, stop Flask 5011, `unset CORE_IDENTITY_PG_RESET_ENABLED`, then restart it with the existing PG preview configuration. Verify the request endpoint again returns 503 `PG_PASSWORD_RESET_DISABLED`. Other services and BEAM remain unchanged.
