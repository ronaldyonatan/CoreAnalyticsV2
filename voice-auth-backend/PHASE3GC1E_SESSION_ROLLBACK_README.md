# Phase 3G-C1-E — Disposable session revocation rollback

New files only. No existing route, repository, schema, grant, or environment file modified. This supplements C1-D with a nonzero session fixture inside a single transaction, and confirms revocation plus audit then explicit rollback.

## Requirements
- PostgreSQL development bound to localhost:5433, DB `coreanalytics`, role `coreanalytics_app`; credentials already configured in terminal.
- Existing disposable account `ca_test_c1d_rollback`: inactive, NULL password, no group memberships and **no sessions**.
- `CORE_IDENTITY_PG_MANAGEMENT_C1_WRITE` **not** `YES_LOCAL_ONLY`.
- Grants already supplied in C1-D (no SQL privilege changes in this patch).
- Never run against production or a shared container.

## Run
```
cd ~/CoreAnalyticsV2/voice-auth-backend
PYTHONPATH=. python tools/phase3gc1e_session_rollback.py
PYTHONPATH=. python tools/phase3gc1e_session_rollback.py --live
```

Only after verifying the exact script and database target:
```
PYTHONPATH=. python tools/phase3gc1e_session_rollback.py --rollback-test --ack-rollback
```

The rollback test temporarily inserts a synthetic session for the disposable user, revokes it, inserts an activity audit, confirms both within the transaction, then unconditionally rolls back and verifies zero persisted session and audit rows. It does not test production CSRF/write authorization or actual user login. PostgreSQL sequences may advance even when transactions roll back; this is normal.

**Security blocker for HTTP C1-E:** C1-B currently checks `USER_MANAGEMENT` `can_view` for writes and uses a locally configured shared CSRF secret; neither establishes BEAM-equivalent write permission. Do **not** enable HTTP C1 write until write authorization and frontend CSRF integration are reviewed and verified.
