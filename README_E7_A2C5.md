# E7-A2C5 — HBA and Database CONNECT Diagnostics (read-only)

Context: E7-A2C4 found 4 `host trust`, 2 `local trust`, and effective CONNECT on both test and main DB. This does **not** prove the transfer login can authenticate through those rules; `pg_hba_file_rules` must be reviewed **in order** and by connection type, database, username and address.

## Run

```bash
cd ~/CoreAnalyticsV2
unzip -n ~/Downloads/CoreAnalyticsV2-E7A2C5-HBA-Connect-Diagnostic.zip -d .
cd voice-auth-backend
docker exec -i postgres-db psql -U postgres -d coreanalytics_c1_test -v ON_ERROR_STOP=1 < tools/e7a2c5_hba_connect_diagnostic.sql
```

Output contains HBA network ranges and role names (internal infrastructure metadata), but **no password hashes**. Redact internal IP/networks if sharing logs publicly. The role output only reports whether a password exists, not its value.

**Do not** provision a password, use `--commit-test-transfer`, modify `pg_hba.conf`, or revoke database-wide `CONNECT` from `PUBLIC` yet. `REVOKE ... FROM PUBLIC` may disrupt unrelated applications and must only be considered with a reviewed per-role grant plan. Since PostgreSQL roles are cluster-wide, using a separately isolated PostgreSQL test cluster is the preferred option for processing real biometric data.

Source connectors (SQL Server, PostgreSQL) are not the metadata BEAM gateway; no changes to those connectors here.
