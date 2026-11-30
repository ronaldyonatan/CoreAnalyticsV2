# Phase 3G-C1-D — Guarded rollback verification

The default invocation does not connect to the DB. `--live` reads only privileges, role and identity. The explicit `--rollback-test` uses an existing **disposable** `ca_c1d_*` account and always rolls back a combined UPDATE user + session revoke + audit INSERT transaction. It must only be used on localhost PostgreSQL dev `127.0.0.1:5433/coreanalytics` with `coreanalytics_app` and `CORE_IDENTITY_PG_MANAGEMENT_C1_WRITE` disabled. No executable schema or GRANT files are included.

Run:

```bash
cd ~/CoreAnalyticsV2/voice-auth-backend
PYTHONPATH=. python tools/phase3gc1d_rollback_test.py
PYTHONPATH=. python tools/phase3gc1d_rollback_test.py --live
```

**Do not run `--rollback-test` yet.** Prerequisites: independently review C1 repository and HTTP guard, create a disposable account whose username begins with `ca_c1d_`, ensure it is not used by a person, review permission grants against app needs and acquire explicit approval. Once permitted, invocation uses `--rollback-test --ack-rollback --test-user-id <disposable-uuid>`.

**Findings that require attention before grants:**
- PG adapter uses a *separate read-write connection*, while read-side `_connect()` has been observed defaulting to read-only. Confirm DB role-level default transaction properties and ensure write connection is safe and restricted.
- The C1-B HTTP guard uses a shared static secret in `X-CA-C1-CSRF`; it does not yet integrate with regular frontend per-session CSRF. This is a local preview only, **not production-ready**.
- The `USER_MANAGEMENT` `can_view` menu grant is currently reused for mutation permission. That matches current minimal data model but requires a deliberate policy decision: read-only menu members may be allowed to modify users. Review before enabling any C1 write.
- The rollback test only verifies SQL atomicity on a disposable account. It does not prove full HTTP enforcement or frontend parity.

**Column-level grants required by current C1 repository for later review (NOT executed):**
`ca_identity.user_account`: UPDATE `(display_name,email,email_normalized,updated_at,is_active,is_locked,failed_login_count,locked_at,lock_reason,last_failed_login_at)`
`ca_identity.user_session`: UPDATE `(revoked_at,revoked_reason)`
No INSERT/DELETE grants for these tables are needed at C1. A database administrator must approve and apply reviewed permissions only after test account and authorization checks are complete.
