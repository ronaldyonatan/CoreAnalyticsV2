# E7-A2C12 Positive Test Fix

Changes only `voice-auth-backend/tools/e7a2c12_transfer_positive.sql`.

## Root cause
The original positive test called `has_table_privilege(current_user, 'ca_identity.table', 'INSERT')`. Resolution of a schema-qualified text relation name fails with `permission denied for schema ca_identity` when the login has no direct USAGE on that schema. This is an expected access boundary, not a password failure.

The updated read-only test finds OIDs via `pg_catalog.pg_class`/`pg_namespace`, ensures both candidate tables exist, and checks direct INSERT permissions by OID without resolving through the protected schema. It does **not** grant privileges, switch roles, or read/write biometric rows.

## Apply on Mac

```bash
cd ~/CoreAnalyticsV2
unzip -o ~/Downloads/CoreAnalyticsV2-E7A2C12-Positive-Test-Fix.zip -d .
cd voice-auth-backend
docker cp tools/e7a2c12_transfer_positive.sql postgres-db:/tmp/e7a2c12_transfer_positive.sql

docker exec -it postgres-db psql -h 127.0.0.1 \
  -U coreanalytics_e7a2_voice_transfer_login \
  -d coreanalytics_c1_test -W -v ON_ERROR_STOP=1 \
  -f /tmp/e7a2c12_transfer_positive.sql
```

Expected PASS notice and result. No PostgreSQL restart.

## Production rejection test

```bash
docker exec -it postgres-db psql -h 127.0.0.1 \
  -U coreanalytics_e7a2_voice_transfer_login \
  -d coreanalytics -W -c 'SELECT 1;'
```

Expected failure with `pg_hba.conf rejects connection` (the HBA reject rule may be evaluated before password verification).

Do not transfer biometrics until both checks pass.
