# Phase 3G-C1-F — guarded email integrity, audit failure, row serialization

This patch adds **one standalone script** and **this README**. No application files, schema, grants, or HTTP behavior are changed.

Run from `~/CoreAnalyticsV2/voice-auth-backend` with the working PostgreSQL development environment:

```bash
PYTHONPATH=. python tools/phase3gc1f_integrity_test.py
PYTHONPATH=. python tools/phase3gc1f_integrity_test.py --live
```

After verifying that the local PostgreSQL container is isolated development and HTTP C1 write flag is unset:

```bash
PYTHONPATH=. python tools/phase3gc1f_integrity_test.py --rollback-test --ack-rollback
```

The mutation mode performs SQL UPDATEs and a deliberately invalid audit INSERT *within explicit uncommitted transactions*, then rolls back even on exceptions. The two-connection check verifies row-lock serialization of concurrent updates **to the same disposable account**. It does **not** establish simultaneous unique-email claims across different users; that remains a distinct future test. Verify backup/scope and do not run against production. A PostgreSQL identity sequence can advance even when INSERT is rolled back; this script's invalid audit insertion should fail before sequence consumption is relied upon, but sequence behavior should not be assumed transactional.

Guardrails: local 127.0.0.1/localhost port 5433 only, database `coreanalytics`, role `coreanalytics_app`, fixture `ca_test_c1d_rollback` inactive with NULL password and zero group memberships/sessions, explicit `--ack-rollback`, C1 HTTP write flag disabled. No credentials or real email addresses are printed.

Follow-up blockers after PASS: cross-user concurrent unique-email collision test, existing BEAM write authorization parity, frontend CSRF integration, controlled HTTP mutation, remaining C2-C6 CRUD, staging and production cutover.
