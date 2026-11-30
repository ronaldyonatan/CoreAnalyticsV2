# E7-A2C3 — Restricted test voice-transfer login

This patch **does not transfer biometric data**. It changes only the E7-A2C2 transfer script and adds migration 039, verification, and offline test. Preserve existing application routing and default BEAM mode.

## Install / offline check

```bash
cd ~/CoreAnalyticsV2
unzip -o ~/Downloads/CoreAnalyticsV2-E7A2C3-Restricted-Test-Transfer.zip -d .
cd voice-auth-backend
PYTHONPATH=. python tools/e7a2c3_role_contract_test.py
```

## SQL, test database only

```bash
docker exec -i postgres-db psql -U postgres -d coreanalytics_c1_test -v ON_ERROR_STOP=1 < migrations/039_e7a2c3_test_transfer_login.sql
docker exec -i postgres-db psql -U postgres -d coreanalytics_c1_test -v ON_ERROR_STOP=1 < tools/e7a2c3_transfer_login_verify.sql
```

Migration `039` creates PostgreSQL cluster-level role `coreanalytics_e7a2_voice_transfer_login` with `LOGIN`, `NOINHERIT` and **NULL password**, then grants it membership in test migrator role `coreanalytics_e7a2_voice_migrator` (NOLOGIN). It cannot authenticate via password until an administrator sets a credential securely. Role creation is a cluster-level change even if SQL runs against the test database. DO NOT run migration on production and do not grant role membership to `coreanalytics_app`.

## Next step — after reviewing protection / authorization of actual biometric data

Set a strong password interactively using an admin session (never paste password in chat, command arguments, or script):

```bash
docker exec -it postgres-db psql -U postgres -d coreanalytics_c1_test
```

In `psql` run:

```text
\password coreanalytics_e7a2_voice_transfer_login
\q
```

Ensure your Docker Postgres port, pg_hba, and test DB access are appropriately restricted; authenticate over trusted local or TLS connection only. Configure the dedicated login DSN via `E7A2C2_PG_DSN` locally using a secure secret store, without sharing it. The transfer script assumes `psycopg` v3 and permits only `coreanalytics_c1_test`, `session_user=coreanalytics_e7a2_voice_transfer_login`, `current_user` switched transaction-locally to `coreanalytics_e7a2_voice_migrator`.

After a dedicated login/DSN is available and permitted to access user biometric data, run **dry-run only**:

```bash
PYTHONPATH=. python tools/e7a2c2_voice_candidate_transfer.py --confirm-read-beam-voice
```

Dry-run inserts within a transaction and calls ROLLBACK; no test data remains. Do not provide `--commit-test-transfer` until source freeze, data confidentiality, user-ID parity and dry-run are confirmed. Existing sample paths refer to WAV storage and the script does not copy WAV files. Do not start voice login yet.

## Operational caveats

- The login role exists throughout PostgreSQL cluster. After testing, revoke its role membership, expire/revoke its password or drop the login when no longer needed; database-level target guards are essential but do not substitute for network segregation.
- PostgreSQL `SET LOCAL ROLE` checks role membership; it does not by itself prove that a Flask user is authorized. This is **offline migration tooling**, not an HTTP write path.
- The previous preflight observed 3 profiles and 15 samples; these are a snapshot, not a guarantee source is unchanged.
- Verify final counts and checksum/parity with controlled source freeze before enabling a native voice provider.
