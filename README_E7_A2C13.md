# E7-A2C13 — BEAM Voice -> PostgreSQL candidate dry-run (ROLLBACK only)

**Adds only one new wrapper script.** No migration/schema modification, no permission modification, no production cutover. Requires existing `tools/e7a2c2_voice_candidate_transfer.py` from E7-A2C3 and BEAM credentials already configured in `voice-auth-backend/.env`. The source code must be trusted, since it reads sensitive biometric records in memory.

## Why run within `postgres-db` network namespace?

The E7-A2C6 HBA rule permits `coreanalytics_e7a2_voice_transfer_login` only from `127.0.0.1` / `::1` *inside* the PostgreSQL container. A Mac-to-5433 connection comes from a non-loopback IP and is intentionally rejected. `--network container:postgres-db` shares the network namespace without altering HBA, without exposing a new endpoint, and without changing existing running containers. We start a short-lived process using the existing backend image (no app server launched).

## Install

```bash
cd ~/CoreAnalyticsV2
unzip -n ~/Downloads/CoreAnalyticsV2-E7A2C13-Voice-Rollback-DryRun.zip -d .
cd voice-auth-backend
```

## Prerequisites (no biometric read)

- Test PostgreSQL `postgres-db` running and dedicated transfer LOGIN not expired.
- Backend Python image `172.16.20.178/coreanalytics/voice-auth:v1.1.0` available locally with `psycopg` v3 installed.
- The `voice-auth-backend/.env` file has *test-authorized* BEAM Core API URL, token and connection settings. No real credentials or biometric records should be shared in chat, logs, screenshots, ZIPs, or version control.
- Source BEAM must be reachable **from the Docker network namespace**; do not bypass production firewalls for this test.
- This is a sensitive biometric processing operation even though it rolls back database writes. Use an approved environment and limit access.

Check Python dependency and bind mount without loading BEAM:

```bash
docker run --rm --network container:postgres-db \
  --entrypoint python \
  --mount "type=bind,source=$PWD,target=/work,readonly" \
  -w /work \
  172.16.20.178/coreanalytics/voice-auth:v1.1.0 \
  -c 'import psycopg, requests, dotenv; print("PASS: runtime dependencies present")'
```

**Important:** image entrypoint may be overridden above; this check will not start the HTTP service. Docker image may not have current code; the read-only bind mount ensures the workspace scripts are used.

## Dry-run (read only from BEAM; INSERT + ROLLBACK in test PostgreSQL)

```bash
docker run --rm -it --network container:postgres-db \
  --entrypoint python \
  --mount "type=bind,source=$PWD,target=/work,readonly" \
  -w /work \
  172.16.20.178/coreanalytics/voice-auth:v1.1.0 \
  tools/e7a2c13_safe_dryrun.py
```

Password is requested interactively. Only enter password for `coreanalytics_e7a2_voice_transfer_login`. No password is placed in Docker command arguments or container configuration environment. The wrapper supplies the existing script with an in-process DSN and the sole flag `--confirm-read-beam-voice`; it never permits `--commit-test-transfer`.

Expected success:

```
PASS: DRY RUN rolled back; profiles=3, samples=15
NO BIOMETRIC CONTENT EXPORTED OR COMMITTED
```

Counts are expected based on the **previous** BEAM snapshot and may change; the source is re-read on every run. Failure may result from credentials, network access to BEAM, missing user IDs in PostgreSQL test Identity, schema grants, or source changes; **do not add broad grants or retry repeatedly without diagnosis**.

## Verify zero candidate rows (admin read-only; no credentials in command)

```bash
docker exec -it postgres-db psql -h 127.0.0.1 -U postgres \
  -d coreanalytics_c1_test -W -v ON_ERROR_STOP=1 \
  -c 'SELECT (SELECT count(*) FROM ca_identity.e7a2_voice_profile_candidate) AS profiles, (SELECT count(*) FROM ca_identity.e7a2_voice_sample_candidate) AS samples;'
```

Both values must remain `0`. If either count is nonzero, stop and investigate before any further migration.

## Security/operational notes

- Source is not frozen, and file storage (WAV) is not copied. This is not voice cutover readiness.
- The existing transfer script suppresses exception details and BEAM debug output to avoid leaking IDs/embeddings; do not enable verbose HTTP logging.
- Successful rollback means a transaction-level insertion check passed but does **not** independently prove model compatibility, audio-file availability, or production isolation beyond earlier HBA tests.
- Transfer login password has a 24-hour expiry from activation; if expired, do not reactivate casually. Coordinate a new short maintenance window.
- Existing BEAM remains source of truth; Voice PostgreSQL feature flags remain OFF.
