# E6-E1 — Native Connections candidate (test-only)

Scope: introduce a typed, non-secret **candidate** model for the 8 existing Connections from E6-C snapshot. **No runtime API changes, no credentials, no PostgreSQL provider activation.** Only the test DB `coreanalytics_c1_test` may be modified.

## Run

From `~/CoreAnalyticsV2`:

```bash
unzip -n ~/Downloads/CoreAnalyticsV2-E6E1-Connections-Candidate.zip -d .
cd voice-auth-backend
docker exec -i postgres-db psql -U postgres -d coreanalytics_c1_test -v ON_ERROR_STOP=1 < migrations/030_e6e_connections_candidate.sql
docker exec -i postgres-db psql -U postgres -d coreanalytics_c1_test -v ON_ERROR_STOP=1 -v snapshot_id=a31ffcd2-f27d-4b71-9c1d-e982c26aaced < tools/e6e_import_connections_test.sql
docker exec -i postgres-db psql -U postgres -d coreanalytics_c1_test -v ON_ERROR_STOP=1 < tools/e6e_verify_connections_test.sql
```

Expected: 8 candidates, 8 REKEY_REQUIRED, 0 missing owners, 0 creator/owner mismatches, 13 linked datasets. A mismatch **stops** the import, and it should be reviewed rather than bypassed.

**Security:** The candidate metadata includes server hostnames and login usernames. Do not paste or upload raw rows. No encrypted_password column, no tokens or plaintext credential material. `source_is_active` describes the SQL Server source; the candidate is NOT live or usable for connecting.

**Known limitations:** Source `created_by` must equal object owner; if a legacy owner transfer occurred, the safe validation intentionally blocks. Owner and creator may differ legitimately. Don't change UUIDs to force pass. The source connection types are normalized to uppercase and must match SQLSERVER/POSTGRESQL/TYPESENSE. Timezone semantics of SQL Server datetime2 are preserved as naive timestamps pending review. The SQL snapshot itself is historical (collected at snapshot timestamp); re-export/reconcile source changes before any actual cutover. Future work: encryption strategy, native CRUD, anti-SSRF connection tests, API parity, and data-plane compatibility.

Rollback test candidate table only:

```bash
docker exec -i postgres-db psql -U postgres -d coreanalytics_c1_test -v ON_ERROR_STOP=1 < migrations/030_e6e_connections_candidate_rollback.sql
```

Never apply these SQL files to `coreanalytics` or change `CORE_IDENTITY_PG_DATABASE` on a running backend.
