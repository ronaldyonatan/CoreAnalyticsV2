# E7-A2A — Voice identity candidate schema (PostgreSQL test/staging only)

Based on actual enrollment and identification source from E7-A-Source.zip.

- Creates **empty** profile and sample candidate tables under `ca_identity`.
- Stores float32 embeddings as bytea and relative WAV storage paths only, no WAV audio in database.
- Prevents multiple ACTIVE profiles per user, enforces sample/profile FK and dimension constraints.
- No profiles copied from BEAM; no credentials, access or session flags changed.
- No application permission to read or mutate biometric embeddings. DBA owns tables.
- Not connected to HTTP or Flask; production voice still uses BEAM default.
- PostgreSQL login/identity provider must not be changed yet.

Apply ONLY on `coreanalytics_c1_test`:

```bash
cd ~/CoreAnalyticsV2
unzip -n ~/Downloads/CoreAnalyticsV2-E7A2A-Voice-Schema-Candidate.zip -d .
cd voice-auth-backend
docker exec -i postgres-db psql -U postgres -d coreanalytics_c1_test -v ON_ERROR_STOP=1 < migrations/036_e7a2_voice_identity_candidate_test.sql
docker exec -i postgres-db psql -U postgres -d coreanalytics_c1_test -v ON_ERROR_STOP=1 < tools/e7a2a_voice_schema_verify.sql
```

Rollback if empty only: `migrations/036_e7a2_voice_identity_candidate_test_rollback.sql`.

Next: native voice read repository with dedicated restricted privileges, safe migration of embeddings and profile ownership, then end-to-end match/session and duplicate detection. Keep E7-A1 provider guard ON until parity passes.
