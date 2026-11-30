# E6-E3 — Connections Read Positive-Path Integration

Additive test-only package. No application source or DB migration is changed.

## Prerequisites

- E6-E1: eight candidate Connections from snapshot `a31ffcd2-f27d-4b71-9c1d-e982c26aaced`
- E6-D3B/D4C: eight migrated Connection owners and configured Admin Group
- E6-E2: `studio_connections_pg_read.py`, `SELECT` privileges on candidate table
- Docker container `postgres-db`, isolated database `coreanalytics_c1_test`, application role `coreanalytics_app`

## Run

From `voice-auth-backend`:

```bash
CORE_IDENTITY_PG_DATABASE=coreanalytics_c1_test PYTHONPATH=. \
  python tools/e6e3_connections_positive_integration.py
```

Run uses a unique UUID and temporarily commits *synthetic* users, groups, one Connection, one ownership, and sharing rules; test repository uses actual `coreanalytics_app`. It NEVER activates original migrated inactive fixture identities or changes the eight original connection candidates. It automatically cleans up fixtures on normal exit or test assertion failure.

If abruptly interrupted after setup, use the printed `Recovery:` command with the unique Run ID. Never run parallel E6-E3 tests.

## Scope

PASS proves positive read filtering in direct repository calls; not Flask HTTP, connection secrets, or native CRUD. Existing BEAM remains default. Credential state is always `REKEY_REQUIRED` and test_connection false.
