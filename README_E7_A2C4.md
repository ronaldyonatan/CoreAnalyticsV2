# E7-A2C4 — Postgres transfer credential safety audit (read only)

This stage **does not set a password** or copy any biometric data. It checks migration role membership, app INSERT denial, and summarizes PostgreSQL HBA authentication methods plus whether the cluster-wide transfer role can connect to both test and production databases.

Run only in `coreanalytics_c1_test`:

```bash
cd ~/CoreAnalyticsV2/voice-auth-backend
docker exec -i postgres-db psql -U postgres -d coreanalytics_c1_test -v ON_ERROR_STOP=1 < tools/e7a2c4_transfer_auth_preflight.sql
```

**Security gate**: Do NOT set a password while a relevant `host ... trust` rule could authenticate this role, or while production `coreanalytics` is reachable by this role. PostgreSQL `CONNECT` is typically granted through PUBLIC; do not globally revoke PUBLIC CONNECT as part of this trial. First design a role-specific HBA rule and test-only connection policy. HBA rule matching is first-match; summarized counts are not sufficient to certify safety. Never paste passwords, DSNs, HBA address details, or biometrics into chat.

For this pass, send only the summary counts and CONNECT boolean table, and we can plan the safe restricted connection setup.
