# E6-E4C — Python-to-PostgreSQL transactional integration test

**Test only.** Adds one file, `voice-auth-backend/tools/e6e4c_python_pg_integration.py`; no existing files are replaced. No migration, no app changes, no Flask route and no BEAM cutover.

## Requirements

- Migrations E6-E4A (`032`) and E6-E4B (`033`) already applied to **`coreanalytics_c1_test`**.
- Local PostgreSQL Docker container **`postgres-db`**, allowing `docker exec` as DB superuser for synthetic fixtures only.
- Local `.env` loaded by the script with `CORE_IDENTITY_PG_HOST=127.0.0.1` (or localhost), `CORE_IDENTITY_PG_PORT=5433`, `CORE_IDENTITY_PG_USER=coreanalytics_app`, and a password.
- Python dependencies `psycopg`, `cryptography`, `python-dotenv` in your existing virtualenv.
- Never run as a server/API endpoint, never deploy security-definer E6E4B function to production. The `actor_id` input remains spoofable by an HTTP client; the database function currently trusts `p_actor` after only active-user validation.

## Run (Mac)

```bash
cd ~/CoreAnalyticsV2
unzip -n ~/Downloads/CoreAnalyticsV2-E6E4C-Python-PG-Integration.zip -d .
cd voice-auth-backend
python -m py_compile tools/e6e4c_python_pg_integration.py
CORE_IDENTITY_PG_DATABASE=coreanalytics_c1_test PYTHONPATH=. python tools/e6e4c_python_pg_integration.py
```

**Expected:** `RESULT: E6-E4C PYTHON -> POSTGRESQL INTEGRATION PASS (NOT HTTP)` and `PASS: committed synthetic E6-E4C fixtures cleaned up`.

The test generates a new random AES key **in memory**, creates synthetic active users without passwords, tests CREATE/UPDATE/REKEY/DEACTIVATE through the actual Python service, reads encrypted envelopes only through the local PostgreSQL admin CLI, checks AES-GCM/UUID integrity, confirms `coreanalytics_app` has no direct vault SELECT, tests forbidden actor and bad-port transaction rollback, then cleans up fixtures. Secrets and ciphertext are never displayed.

During the test, synthetic rows are temporarily committed to allow separate PostgreSQL connections. If interrupted before cleanup, the script prints an exact recovery command. Recovery is limited to UUIDs derived from a run ID and checks naming conventions before deletion.

**Important:** E6-E4C is a positive-path test of the *isolated test tables*, not the eight migrated Connections, HTTP session binding, API parity, network connection testing, key rotation policy, production-ready authorization, or secure runtime secret-store design. BEAM remains active and both Identity write gates remain OFF.
