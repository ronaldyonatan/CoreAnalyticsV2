# E6-D3B — CoreAnalyticsV2 Ownership controlled test promotion

## Scope

- Only `coreanalytics_c1_test` (never production `coreanalytics`)
- Adds test-only marker table and promotes **42 owners, 3 shares** from previously reconciled snapshot
- Creates **2 inactive passwordless user fixture rows and 1 inactive group fixture** in isolated test DB; no real identity records are copied
- **NO runtime provider or flag changes**; BEAM remains active
- Importantly, admin membership and runtime authorization **are not proved**; separate E6-D4 test is required. Candidate admin-group is not promoted as a runtime mapping because E6-B provider uses `group_code='ADMIN'`, which must be reconciled separately.
- Rollback refuses to continue if material rows or fixture identity status changed; does not remove candidate tables or snapshot.

## Install

Unzip with `unzip -n` from project root; only adds four new files, without overwriting existing files.

```bash
cd ~/CoreAnalyticsV2/voice-auth-backend
docker exec -i postgres-db psql -U postgres -d coreanalytics_c1_test -v ON_ERROR_STOP=1 < migrations/028_e6d3b_promotion_marker.sql
```

## Promote

```bash
docker exec -i postgres-db psql -U postgres -d coreanalytics_c1_test -v ON_ERROR_STOP=1 -v snapshot_id=a31ffcd2-f27d-4b71-9c1d-e982c26aaced < tools/e6d3b_promote_test.sql
```

## Verify

```bash
docker exec -i postgres-db psql -U postgres -d coreanalytics_c1_test -v ON_ERROR_STOP=1 -v snapshot_id=a31ffcd2-f27d-4b71-9c1d-e982c26aaced < tools/e6d3b_verify_test.sql
```

Expected: `committed_batches=1, live_owner=42, live_share=3, inactive_fixtures_user=2, inactive_fixtures_group=1`.

## Optional rollback (only if specifically needed)

```bash
docker exec -i postgres-db psql -U postgres -d coreanalytics_c1_test -v ON_ERROR_STOP=1 -v snapshot_id=a31ffcd2-f27d-4b71-9c1d-e982c26aaced < tools/e6d3b_rollback_test.sql
```

**Do not** activate read provider or change `CORE_IDENTITY_PG_DATABASE` of any running service. Existing source data are not included in ZIP and need not be uploaded.
