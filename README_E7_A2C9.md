# E7-A2C9 — Positive SCRAM Login Verification

Scope: read-only PostgreSQL test DB only. **No HBA, role, password, grants, or biometric data changes.**

The active HBA showed role-specific SCRAM rules for the transfer role, general `trust` for local/loopback users and general `scram-sha-256` for non-loopback TCP. Instead of altering shared HBA immediately, verify password authentication on the non-loopback TCP path for service/admin roles using a password entered at the psql prompt.

## Run

```sh
cd ~/CoreAnalyticsV2
unzip -n ~/Downloads/CoreAnalyticsV2-E7A2C9-SCRAM-Positive-Probe.zip -d .
cd voice-auth-backend
bash tools/e7a2c9_scram_positive_probe.sh coreanalytics_app
bash tools/e7a2c9_scram_positive_probe.sh coreanalytics_migrator
bash tools/e7a2c9_scram_positive_probe.sh postgres
```

Use the existing password for each role (no need to rotate or disclose). If you don't know a password, **do not guess or change it** just to pass this test; report that the role cannot be verified. A successful login on non-loopback TCP indicates password authentication worked through an applicable HBA rule. It does not by itself prove all services can survive changing TRUST; there may be socket-based or localhost connections configured without credentials.

Expected on success: `PASS: non-loopback TCP authentication succeeded` with the database name, role and container address. On a wrong password expect `FATAL: password authentication failed` and a nonzero exit status.

## Guardrails

- Requires interactive TTY; do not pass password via env/CLI/ChatGPT.
- Uses `psql -W` and non-loopback container IPv4 to bypass the general local/loopback TRUST rules.
- Does not log credentials or write files.
- If the container lacks a usable non-loopback IPv4, script fails closed.
- The session does not change roles, HBA, accounts, or database data.
- **Do not disable all TRUST entries yet**. First inventory every service's socket/loopback connection method, and preserve emergency administrator access and a tested rollback.
- Transfer login remains `NOLOGIN` and without password. Biometric migration remains OFF.
