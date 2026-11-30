# E7-A2C15 — Guarded Native Identity Import (coreanalytics_c1_test ONLY)

This package adds **3 files only**, no replacements of application code. It does not change BEAM, Voice profiles/samples, prod DB, HBA, Docker images, or auth routing.

Evidence from E7-A2C14: 3 BEAM Voice owners, 2 PG users, 1 matched, 2 missing, existing metadata drift = 1, no username/email conflicts, and API password hashes unavailable.

## Behavioral safeguards
- Target DB and transfer login/SET LOCAL ROLE are hardcoded.
- Fetches 3 BEAM owners over existing API, never prints IDs, username, email, or credentials.
- Enforces expected baseline **3/2/1/2** and drift count **1**; if changes, refuses to import.
- Only 2 missing UUIDs inserted. Existing matching UUID is **never updated**.
- New users are `is_active=false`, omit `password_hash` so it remains NULL; authentication enablement is out of scope.
- Pre-checks existing username, email, `email_normalized` and source collisions; PG constraints are final defense.
- Candidate Voice tables must both be empty. Default is read-only; write requires `--execute` plus exact interactive phrase.
- One PG transaction, rollback on failure, commit only after checking inserted count/inactive state.
- Temporary column-only privileges, separately applied/revoked by administrator.
- Assumes user_account DDL matches prior local Identity DDL (password_hash nullable, no default). Runtime checks this contract.
- This is NOT production Identity import, account activation, credential migration, nor Voice biometric transfer.

## Install
Download and place ZIP in `~/Downloads`, then:

```bash
cd ~/CoreAnalyticsV2
unzip -n ~/Downloads/CoreAnalyticsV2-E7A2C15-Controlled-Identity-Import.zip -d .
cd voice-auth-backend
ls -l tools/e7a2c15_*
```

## Step 1: Admin grants (test DB only)

```bash
docker cp tools/e7a2c15_grant_test_only.sql postgres-db:/tmp/e7a2c15_grant_test_only.sql
docker exec -it postgres-db psql -h 127.0.0.1 -U postgres \
  -d coreanalytics_c1_test -W -v ON_ERROR_STOP=1 \
  -f /tmp/e7a2c15_grant_test_only.sql
```

Admin `postgres` password is prompted and not stored.

## Step 2: Dry run

```bash
docker run --rm -it --platform linux/amd64 --network container:postgres-db \
  --entrypoint sh --mount "type=bind,source=$PWD,target=/work,readonly" -w /work \
  172.16.20.178/coreanalytics/voice-auth:v1.1.0 \
  -c 'set -e; python -m pip install -q --disable-pip-version-check --no-cache-dir \
       --target /tmp/e7a2c15-deps "psycopg[binary]>=3,<4"; \
       PYTHONPATH=/tmp/e7a2c15-deps:/work python tools/e7a2c15_controlled_identity_import.py'
```

Expected `RESULT: READY_FOR_GUARDED_TEST_IMPORT; READ ONLY; rows_to_insert: 2`.

## Step 3: Explicitly authorized commit (do ONLY after review of dry-run output)
Use same Docker command but append `--execute` after the python filename. Confirmation phrase: `IMPORT 2 DISABLED IDENTITIES INTO TEST`. Never paste passwords into chat. Expected `RESULT: COMMITTED_TEST_ONLY; inserted_inactive_identities: 2`.

## Step 4: Independently verify with E7-A2C14
Rerun E7-A2C14 read-only preflight; expected matched UUID=3 and missing UUID=0. Drift may remain 1 because no existing user modified.

## Step 5: Revoke temporary privileges
Once E7-A2C14 succeeds, run `e7a2c15_revoke_test_only.sql` as `postgres` against `coreanalytics_c1_test`. Preserve `SELECT(user_id)` for Voice candidate FK check. Do not revoke on production.

## Notes
- Password hash remains unavailable in source API. Future password-login migration needs separate authorized credentials strategy. New inactive accounts cannot authenticate until explicitly reviewed and enabled.
- If the count changes or a step fails, STOP. Don't weaken roles, skip guards, or retry blind.
