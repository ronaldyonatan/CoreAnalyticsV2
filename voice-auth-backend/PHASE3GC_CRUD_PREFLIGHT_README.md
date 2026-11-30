# Phase 3G-C — Native Management CRUD Preflight

This is an **inventory-only** patch. No existing files are replaced, no DDL is applied, no mutation routes are enabled, and **no data is changed**. Existing BEAM permission design is preserved.

## Contents

- `tools/phase3gc_crud_preflight.py` — static writer/guard contract check and optional local PG read-only metadata inventory.

## Run

```bash
cd ~/CoreAnalyticsV2/voice-auth-backend
source ~/CoreAnalyticsV2/.venv/bin/activate
PYTHONPATH=. python tools/phase3gc_crud_preflight.py
```

To inspect local PostgreSQL metadata, in a Terminal with existing `CORE_IDENTITY_PG_HOST`, `_PORT`, `_DATABASE`, `_USER`, and `_PASSWORD` variables set:

```bash
PYTHONPATH=. python tools/phase3gc_crud_preflight.py --live
```

`--live` forces `default_transaction_read_only=on`, requires loopback host, the `coreanalytics` database and the `coreanalytics_app` role, and only selects schema/permission/constraint metadata. Passwords, hashes, reset tokens, session cookies, and user records are not printed.

## Roadmap after preflight

1. Verify database constraints, uniqueness and permissions, then map BEAM success/error contracts for profile/status/unlock and group CRUD.
2. Prepare *separate, explicit* PostgreSQL management write gate (default **disabled**) with session + CSRF + server-enforced RBAC for every mutation. Never use menu `can_view` alone as blanket write authorization; follow existing BEAM policy for write operations.
3. Implement transactions, update timestamps and audit attribution; avoid changing identity passwords, active sessions, or grants without the appropriate contract.
4. Use local test-only records, verify rollback, and keep 5001, BEAM and production untouched.
5. Only after passing negative/positive HTTP tests should any PG mutation be enabled.

**Security note:** the existing Phase 3G-B Security Gate rejects POST/PUT/PATCH/DELETE in PG preview with `PG_MANAGEMENT_WRITE_DISABLED`. Leave it in place until a separately reviewed write implementation is ready.
