# E6-D1: Typed Ownership Reconciliation (isolated PostgreSQL only)

**Scope:** E6-C snapshot -> typed, constrained PostgreSQL *candidate* tables. NOT active `ca_studio.object_owner` or `ca_studio.object_share`. No changes to source code or BEAM, Identity, Connections, UI or runtime flags. Existing E6-B/C schema assumed present. This package contains **only new files**.

Why not immediately promote 42 owners? `coreanalytics_c1_test` was initialized with `pg_dump --schema-only` and may have no identity accounts. `object_owner.owner_user_id` is FK-linked to `ca_identity.user_account`. Reconciliation must precede promotion. Avoid manufacturing/auto-activating user accounts to bypass the FK.

## Apply once (Mac, in backend directory)

```bash
cd ~/CoreAnalyticsV2
unzip -n ~/Downloads/CoreAnalyticsV2-E6D-Ownership-Reconciliation.zip -d .
cd voice-auth-backend

docker exec -i postgres-db psql -U postgres -d coreanalytics_c1_test -v ON_ERROR_STOP=1 < migrations/027_e6d_ownership_candidate.sql

docker exec -i postgres-db psql -U postgres -d coreanalytics_c1_test -v ON_ERROR_STOP=1 -v snapshot_id=a31ffcd2-f27d-4b71-9c1d-e982c26aaced < tools/e6d_reconcile_snapshot.sql

docker exec -i postgres-db psql -U postgres -d coreanalytics_c1_test -v ON_ERROR_STOP=1 -v snapshot_id=a31ffcd2-f27d-4b71-9c1d-e982c26aaced < tools/e6d_identity_reconciliation.sql
```

Expected: 42 owners / 3 shares / 1 admin group typed candidates. Report gives aggregate missing identities/groups. Do not paste snapshot JSON or credential details.

**Important:** reconcile script intentionally refuses to run twice on the same snapshot. If you see “already reconciled”, do not run rollback without first checking existing data. If any validation fails, the transaction rolls back atomically.

## Next stage

Once Identity UUIDs and admin group semantics are available in an isolated environment, prepare a separately reviewed **explicit opt-in promotion** that uses a single transaction, checks users/groups/share owners, matches snapshot checksums, and can be rolled back. Existing E6-B read provider is disabled by default. No production switches are authorized by this test.

## Rollback (only if specifically needed)

```bash
docker exec -i postgres-db psql -U postgres -d coreanalytics_c1_test -v ON_ERROR_STOP=1 < migrations/027_e6d_ownership_candidate_rollback.sql
```

This drops only test E6-D candidate tables, NOT E6-C snapshot or active tables. Do not use it to resolve a validation failure without inspecting the cause.
