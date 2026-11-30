# E7-A2C12 — Dedicated Voice Transfer Login (TEST ONLY)

This patch adds three SQL files only. It does **not** modify application code, BEAM, production data, or Voice Login mode. Run against Docker container `postgres-db` and database `coreanalytics_c1_test` only. This is security-sensitive: target role is cluster-wide, HBA must still have E7-A2C6's *first-match* guard, and E7-A2C11 must already be applied. PostgreSQL replication `trust` rules still need later separate review.

## 1. Copy scripts inside container (not necessary for SQL semantics; lets `\i` work)

From `~/CoreAnalyticsV2/voice-auth-backend`:

```sh
docker cp tools/e7a2c12_transfer_preflight.sql postgres-db:/tmp/e7a2c12_transfer_preflight.sql
docker cp tools/e7a2c12_activate_transfer.sql postgres-db:/tmp/e7a2c12_activate_transfer.sql
docker cp tools/e7a2c12_transfer_positive.sql postgres-db:/tmp/e7a2c12_transfer_positive.sql
```

## 2. Preflight (read only)

```sh
docker exec -it postgres-db psql -h 127.0.0.1 -U postgres -d coreanalytics_c1_test -W -v ON_ERROR_STOP=1 -f /tmp/e7a2c12_transfer_preflight.sql
```

**STOP** if not PASS. Existing account must still be `NOLOGIN` and candidate tables must remain empty.

## 3. Interactive provisioning (password never appears in shell history/chat)

```sh
docker exec -it postgres-db psql -h 127.0.0.1 -U postgres -d coreanalytics_c1_test -W -v ON_ERROR_STOP=1
```

Inside `psql` (each on its own line):

```text
\password coreanalytics_e7a2_voice_transfer_login
\i /tmp/e7a2c12_activate_transfer.sql
\q
```

**Important:** Do **NOT** share passwords, use inline ALTER ROLE PASSWORD literals, or paste a DSN into chat. The password prompt asks you twice. Role is enabled only after password hash is checked as SCRAM. Login has `CONNECTION LIMIT 1` and a password validity of 24 hours. If the SQL fails, the role should remain `NOLOGIN` (unless it was changed independently); inspect and stop.

## 4. Test successful test-DB SCRAM login (no writes)

```sh
docker exec -it postgres-db psql -h 127.0.0.1 -U coreanalytics_e7a2_voice_transfer_login -d coreanalytics_c1_test -W -v ON_ERROR_STOP=1 -f /tmp/e7a2c12_transfer_positive.sql
```

Expected: `E7-A2C12 POSITIVE SCRAM TEST PASS; NO DATA WRITES`.

## 5. Test production DB denied by HBA (expected failure)

```sh
docker exec -it postgres-db psql -h 127.0.0.1 -U coreanalytics_e7a2_voice_transfer_login -d coreanalytics -w -c 'SELECT 1;'
```

Expected: `pg_hba.conf rejects connection ...` or `FATAL: pg_hba.conf rejects connection` (nonzero exit). This must **not** succeed. `-w` avoids an interactive password prompt because HBA should reject before password authentication.

## 6. Emergency disable after tests

```sh
docker exec -it postgres-db psql -h 127.0.0.1 -U postgres -d coreanalytics_c1_test -W -v ON_ERROR_STOP=1 -c 'ALTER ROLE coreanalytics_e7a2_voice_transfer_login NOLOGIN;'
```

If you will not immediately proceed with the migration rehearsal, disable the role. Password validity expires automatically after 24h, but NOLOGIN is the stronger explicit stop. To complete the next authorized dry-run, a fresh, deliberately enabled test session is needed.

## Security caveats

- PostgreSQL `CONNECT` may be PUBLIC on production; HBA denial is the tested boundary and applies only to this login name. Admin/superuser logins are separate and must be protected.
- This stage does not verify `SET LOCAL ROLE` against the real transfer code, does not read from BEAM, does not transfer biometrics, and does not prove user-ID matching.
- Do not enable `--commit-test-transfer`, production Voice Login PostgreSQL or any production write gate in this stage.
- PostgreSQL password expiry does not end existing sessions; `CONNECTION LIMIT 1` is not a complete resource isolation mechanism. Docker host port `5433` listening on all addresses should be firewall-restricted.
