# E6-E4D3A — Stop arbitrary-actor SQL writes

## Why

Migration `033` grants `coreanalytics_app` EXECUTE on a SECURITY DEFINER routine `ca_studio.e6e4b_write_test(p_actor uuid, ...)`. The routine checks that `p_actor` exists and is active, but cannot prove it is the authenticated user. Any holder of the app DB credentials can supply another active owner's UUID. A Flask session check is not a sufficient database-side guarantee while this grant is in place.

This patch **revokes EXECUTE** from `coreanalytics_app` and `PUBLIC` and independently verifies permissions. It changes **only the isolated `coreanalytics_c1_test` database**, requires migration `033`, and performs **no data writes**. Source, existing BEAM endpoints, preview HTTP and read repositories stay unchanged. This is a deliberate hardening step and **not a native write API**.

## Run on Mac, from `~/CoreAnalyticsV2/voice-auth-backend`

```bash
# Import package at repository root (unzip -n)
cd ~/CoreAnalyticsV2/voice-auth-backend

docker exec -i postgres-db psql -U postgres -d coreanalytics_c1_test -v ON_ERROR_STOP=1 \
  < migrations/034_e6e4d3a_revoke_actor_spoof_write_test.sql

docker exec -i postgres-db psql -U postgres -d coreanalytics_c1_test -v ON_ERROR_STOP=1 \
  < tools/e6e4d3a_verify_boundary.sql
```

Expected NOTICE: `PASS: coreanalytics_app cannot execute arbitrary-actor SECURITY DEFINER write` and test result `PASS: E6-E4D3A TRUST BOUNDARY VERIFIED (NO DATA WRITES)`.

## Operational change

The previously successful E6-E4C Python write integration test will **intentionally fail** with insufficient privilege after this migration. Do not re-run it or re-grant the permission: disabling that spoofable function is the point of this security patch. The read-only E6-E4D2 preview should remain unaffected.

## Next E6-E4D3B design

For native writes, bind the authenticated actor at Flask, apply CSRF and connector policy validation, and use a dedicated narrowly scoped DB write channel which cannot be invoked using the general application SQL role. Protect against arbitrary actor injection; never expose the test writer as a general SQL API. Validate data-plane policies and secret handling before HTTP integration. Production write remains OFF.
