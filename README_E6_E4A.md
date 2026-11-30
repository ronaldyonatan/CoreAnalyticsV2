# CoreAnalyticsV2 E6-E4A: test-only native credential-vault foundation

## Scope
- Adds **new files only**. Does not change BEAM-backed Connections, Flask routes, frontend, or active providers.
- AES-256-GCM cryptographic utility gated by `E6E4_VAULT_TEST_ONLY=YES_LOCAL_ONLY` and `CORE_IDENTITY_PG_DATABASE=coreanalytics_c1_test`. Requires `E6E4_VAULT_KEY_B64` to be a base64-encoded 32-byte key, kept outside source and database.
- Ties authenticated encryption to canonical Connection UUID and key version, so ciphertext substitution across connections fails.
- Creates `ca_studio.e6e4_connection_secret_test` in isolated test DB. **No secret import and no DB persistence interface is enabled.** Role `coreanalytics_app` has no access to this table.
- Offline test uses an ephemeral generated key and synthetic token. Do not upload secrets, local snapshots or private configuration.

## Steps
```bash
cd ~/CoreAnalyticsV2
unzip -n ~/Downloads/CoreAnalyticsV2-E6E4A-Vault-Foundation.zip -d .
cd voice-auth-backend
PYTHONPATH=. python tools/e6e4a_vault_contract_test.py
python -m py_compile app/services/studio_connection_vault_pg.py

docker exec -i postgres-db psql -U postgres -d coreanalytics_c1_test -v ON_ERROR_STOP=1 < migrations/032_e6e4a_vault_test.sql
```

Verify without exposing data:
```bash
docker exec postgres-db psql -U postgres -d coreanalytics_c1_test -Atc "SELECT COUNT(*) FROM ca_studio.e6e4_connection_secret_test;"
```
Expected `0`. Do not insert any real secrets yet. Rollback file is `migrations/032_e6e4a_vault_test_rollback.sql` (TEST DB ONLY).

## Next milestone E6-E4B
Introduce test-only transactional repository and SQL-authorized API/service operations for create/edit/disable/rekey with audit, ownership checks, key rotation policy, and secret redaction. Only after this is evaluated should Flask API integration be proposed. Never enable native Connections for active users until BEAM parity and credential migration are verified.
