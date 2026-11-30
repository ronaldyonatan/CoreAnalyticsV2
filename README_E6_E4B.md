# E6-E4B — Test-only transactional write foundation

**Scope:** `coreanalytics_c1_test` ONLY. Additive files only. No API routing, BEAM cutover, or changes to existing source files. No real credentials are imported. Do not deploy the SQL function or this test-role pattern to production.

## Install (Mac, from ~/CoreAnalyticsV2/voice-auth-backend)

```bash
python -m py_compile app/services/studio_connections_pg_write_test.py

docker exec -i postgres-db psql -U postgres -d coreanalytics_c1_test -v ON_ERROR_STOP=1 < migrations/033_e6e4b_transactional_write_test.sql

docker exec -i postgres-db psql -U postgres -d coreanalytics_c1_test -v ON_ERROR_STOP=1 < tools/e6e4b_transactional_rollback_test.sql
```

**Expected:** four `OK` results, two `PASS` notices, `ROLLBACK`, then both permanent counts `0`. Test uses synthetic *dummy bytea* as encrypted envelope to exercise database transaction plumbing ONLY; it does **not** verify cryptographic validity. The E6-E4A offline AES-GCM contract previously passed. The Python module invokes `seal(...)` before DB writes, but Python-to-DB runtime positive-path is not tested by this SQL integration test.

## What is implemented

- New native test-only connection table + append-only audit table (metadata only).
- One SECURITY DEFINER SQL function performing create/update/deactivate/rekey with audit in the same PostgreSQL transaction.
- Owner-only mutation, active actor check, and synthetic rollback integration.
- Secret ciphertext in E6-E4A secret table; direct `coreanalytics_app` access to vault remains denied.
- Service wrapper gated on both `E6E4B_WRITE_TEST_ONLY=YES_LOCAL_ONLY` and E6-E4A `E6E4_VAULT_TEST_ONLY=YES_LOCAL_ONLY`, local host/port, test DB/role. Real API must NEVER call this wrapper.

## Known safety boundary / work left

- **Actor spoofing:** `p_actor` is an input to the test-only SECURITY DEFINER function and has NOT been bound to authenticated Flask session identity. Production grants/mutation privileges must use trusted database identity or a session-secured intermediary. **DO NOT WIRE TO HTTP.**
- Metadata validation, uniqueness rules, server allowlist, per-connector settings, connector test, admin/owner transfer, RLS and key lifecycle are not production-ready.
- Migrated 8 connections remain `REKEY_REQUIRED`. Creation uses a separate test table, not the 8 candidate rows. No connection is activated automatically.
- `p_login=NULL` in UPDATE leaves existing login untouched. This is a primitive, not API parity.
- SQL rollback test uses intentionally artificial envelope bytes, never real secrets; the database validates structural envelope only. The Python wrapper seals with AES-GCM.
- Test function is superuser-owned if migration run as `postgres`; the database guard protects only this isolated test DB and role. Never install it to any production database.

## Rollback migration (requires empty e6e4b_connection_test)

```bash
docker exec -i postgres-db psql -U postgres -d coreanalytics_c1_test -v ON_ERROR_STOP=1 < migrations/033_e6e4b_transactional_write_test_rollback.sql
```

No restart or frontend rebuild required. Existing BEAM and Identity write gates remain unchanged.
