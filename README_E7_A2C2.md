# E7-A2C2 — Isolated Voice Transfer Preparation

This adds a NOLOGIN PostgreSQL migrator role and an **opt-in, default rollback** BEAM-to-PG candidate transfer tool. No existing source files are replaced. Database `coreanalytics` and Flask routes are unchanged.

## Run now

```bash
cd ~/CoreAnalyticsV2
unzip -n ~/Downloads/CoreAnalyticsV2-E7A2C2-Isolated-Voice-Transfer.zip -d .
cd voice-auth-backend
PYTHONPATH=. python tools/e7a2c2_transfer_offline_test.py
docker exec -i postgres-db psql -U postgres -d coreanalytics_c1_test -v ON_ERROR_STOP=1 < migrations/038_e7a2c2_dormant_voice_migrator_test.sql
docker exec -i postgres-db psql -U postgres -d coreanalytics_c1_test -v ON_ERROR_STOP=1 < tools/e7a2c2_verify_migrator.sql
```

## Important

Migration 038 creates `coreanalytics_e7a2_voice_migrator` with NOLOGIN; **it does not create any login or secret**. The transfer tool requires `psycopg>=3`, `E7A2C2_PG_DSN` (a limited PostgreSQL migration login prepared separately by an administrator), and `--confirm-read-beam-voice`. It will explicitly block `postgres`, `coreanalytics_app`, and the live database, and will refuse pre-populated candidate tables or missing Identity UUIDs.

```bash
# Only after a dedicated, limited test migrator login is provisioned and
# a secure DSN is provided out-of-band. This runs transactionally and ROLLS BACK.
PYTHONPATH=. python tools/e7a2c2_voice_candidate_transfer.py --confirm-read-beam-voice
```

**Do not add `--commit-test-transfer` yet.** That mode additionally requires `--confirm-sensitive-test-data` and would copy actual voice biometric embeddings from BEAM into a TEST DB. Obtain authorization for biometric copying, confirm test data protection and storage-path handling, and validate the dry run first. This package does **not** run the transfer, start voice login, create DB credentials, or enable the Flask blueprint.

The tool suppresses existing legacy BEAM HTTP debugging, avoids logging biometric values or IDs, checks foreign-key user parity, and verifies insert counts within one transaction. The sample storage paths are metadata only; WAV files are **not** copied. Live source data can change while the transfer is running: schedule a controlled source freeze / final reconciliation before any cutover.
