# E7-A2B — Voice biometric read-boundary foundation (test only)

Adds a NOLOGIN, SELECT-only role for the candidate voice tables (migration 036),
while the general application role retains no biometric permissions. The read-only repository requires an injected connection in an exact test/staging database, under the reader role and a read-only transaction. It is not imported by routes or enabled for voice login. No
credentials or user data are copied. Existing Python modules remain unchanged.

Execute from `~/CoreAnalyticsV2/voice-auth-backend`:

```bash
PYTHONPATH=. python tools/e7a2b_candidate_repository_test.py
docker exec -i postgres-db psql -U postgres -d coreanalytics_c1_test -v ON_ERROR_STOP=1 < migrations/037_e7a2b_voice_reader_role_test.sql
docker exec -i postgres-db psql -U postgres -d coreanalytics_c1_test -v ON_ERROR_STOP=1 < tools/e7a2b_voice_reader_verify.sql
```

Optional rollback (test only): `migrations/037_e7a2b_voice_reader_role_test_rollback.sql`.
Do not execute migration 037 twice: it intentionally fails if the role exists.

**Important:** Reader privilege is database-only, not production readiness.
Next stage must build a properly authenticated, access-controlled production
read path, migrate encrypted/consented biometric data with validation, and test
false accept/reject thresholds before any native voice login is enabled.
