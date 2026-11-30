# E7-A2C10 — HBA SCRAM staged migration (shared cluster)

This is a **preparation patch only**. It does not modify or reload PostgreSQL, create passwords, enable transfer logins, or copy voice biometrics.

## Scope

- Reads `/var/lib/postgresql/data/pg_hba.conf` in Docker container `postgres-db`.
- Preserves the dedicated E7-A2C6 transfer guard exactly.
- Rewrites **only** three generic auth rules: `local all all trust`, `host all all 127.0.0.1/32 trust`, and `host all all ::1/128 trust` to `scram-sha-256` in a candidate file.
- Leaves replication `trust` unchanged for separate verification; this is **not** a complete cluster hardening.
- Fails closed if the guard or expected number of generic rules differs.
- Optional `--stage` writes local HBA backup and candidate mode 0600 under a mode-0700 directory. It never copies files to container.

## Execute

```bash
cd ~/CoreAnalyticsV2/voice-auth-backend
PYTHONPATH=. python tools/e7a2c10_hba_prepare_test.py
python tools/e7a2c10_hba_prepare.py --plan
python tools/e7a2c10_hba_prepare.py --stage
```

`--stage` fails rather than overwriting existing files. Change `--out-dir` for a new staging run.

## Before deployment (not included)

The earlier E7-A2C9 probes proved three roles authenticate over non-loopback TCP, but did **not** prove services relying on local socket or `localhost` have usable passwords and connection settings. Identify these consumers, ensure password-based connections work, and arrange a rollback route (including alternate admin credentials) before replacing live HBA. Remember that `pg_hba.conf` ordering is first-match and a reload affects the entire cluster. Do not copy the candidate into PostgreSQL yet. Do not enable biometric transfer; login is still NOLOGIN.
