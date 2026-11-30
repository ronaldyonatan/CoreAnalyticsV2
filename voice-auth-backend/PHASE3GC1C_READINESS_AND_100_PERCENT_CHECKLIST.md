# CoreAnalyticsV2 — Phase 3G-C1-C transaction readiness + migration to 100%

**Scope:** Identity & Management migration from BEAM/SQL Server to PostgreSQL. This is not a declaration that the complete CoreAnalyticsV2 platform (ETL/BI) has been migrated.

## C1-C first step (read-only)

1. Keep `CORE_IDENTITY_PG_MANAGEMENT_C1_WRITE` unset on localhost Flask 5011.
2. From `voice-auth-backend`, run `PYTHONPATH=. python tools/phase3gc1c_transaction_readiness.py`.
3. In the terminal with correctly configured local PG credentials run `PYTHONPATH=. python tools/phase3gc1c_transaction_readiness.py --live`.
4. Inspect any BLOCKER output. Do not grant privileges or enable writes solely because this audit passes.

This script only reads repository source and database metadata. `--live` requires PG host localhost, port 5433, database coreanalytics, role coreanalytics_app. It initiates a READ ONLY transaction.

## Checklist to 100% (completion means production cutover + legacy dependency removal)

- [x] PG identity schema established; local structural preflight passed
- [x] PG login + session through localhost 5011 tested
- [x] Management six GET endpoints tested + Security Gate regression 17/17
- [x] C1-A repository offline tests passed
- [x] C1-B HTTP gate security offline 7/7, anonymous 4/4, authenticated write disabled 4/4
- [ ] C1-C read-only metadata and privilege audit (run the new script)
- [ ] Review all repository SQL and HTTP success/error contract parity; verify CSRF session binding and role separation
- [ ] Create disposable LOCAL test user and safe recovery/admin access (no changes to real users)
- [ ] Review minimum column-level UPDATE grants for user_account and user_session; restrict scope to local test DB
- [ ] Exercise profile/status/unlock transaction with disposable records, including audit atomicity and session revocation
- [ ] Test rollback on audit failure, duplicate email (409), non-existing UUID (404), self-deactivation rejection, concurrent updates
- [ ] Test active flag + valid session/CSRF/authorized RBAC and denial without each; switch flag OFF after test
- [ ] Verify independent RBAC 403 from an actual PG user without USER_MANAGEMENT access
- [ ] Build and test Group CRUD: create/update/activate/deactivate
- [ ] Build and test user-group membership + group menu grants matching BEAM can_view model
- [ ] Build and test user registration and voice enrollment / profile storage parity
- [ ] Verify password change/reset/OTP negative + positive flow in staging, rate limits, replay/TTL and email service
- [ ] Identify and migrate remaining BEAM calls (login logging, session lifecycle, user/permission lookups, data consumers); verify via trace/static scan
- [ ] Reconcile imported users/groups/menus/voice metadata; check row counts, keys, permissions, and ownership of writes
- [ ] End-to-end frontend tests (login voice/password, management, dashboard menu authorization) for desktop/mobile
- [ ] Observability: no sensitive audit contents, rate limiting, log retention, backup/restore and rollback rehearsal
- [ ] PostgreSQL production migration plan, secrets rotation, least privileges, connection pooling, CI/tests, deployment runbooks
- [ ] Staging soak / load / concurrency tests and sign-off, then controlled production cutover + monitoring
- [ ] Prove no BEAM dependency remains for intended Identity & Management scope and decommission after fallback window

**Meaning of percentages:** Count of completed checklist entries is a task-tracking metric, NOT a defensible technical migration percentage. Mark 100% only when end-to-end production cutover, reconciled data, and zero required BEAM dependencies are verified.
