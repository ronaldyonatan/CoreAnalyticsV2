# C1 Data Studio — Resilient READ-only parity and next module inventory

Replaces **only** `scripts/c1_studio_connections_parity_and_next_catalog.py`.
Does not modify importer, backend/frontend, database schema or credentials.

## Why
A previous run verified 8 PostgreSQL shadow Connections, then BEAM returned HTTP 500 on `CoreStudioConnectionList`. A source outage must not prevent safe PostgreSQL-only checks or independent next-module inventory.

## Run on Mac
```
cd ~/CoreAnalyticsV2 && \
cp scripts/c1_studio_connections_parity_and_next_catalog.py scripts/c1_studio_connections_parity_and_next_catalog.py.before_retry_fix && \
unzip -o ~/Downloads/C1-DataStudio-Connections-Parity-Resilient-ReadOnly.zip -d . && \
voice-auth-backend/.venv-local-full/bin/python scripts/c1_studio_connections_parity_and_next_catalog.py
```

## Behavior
1. PostgreSQL MAIN READ-only checks ensure checkpoint count, owner rows, no vault entries, all Connections inactive and `REKEY_REQUIRED`, actor users and schema permissions remain fail-closed.
2. Source actor-visible Connection+signed Ownership GET tries at most 2 times; if source is unavailable it is **BLOCKED** rather than marked PASS.
3. Dataset, Pipeline, Chart, Scheduler and Dashboard lists run independently and report PASS/BLOCKED per module.
4. A private redacted report is written in `~/CoreAnalyticsV2-private-backups/c1-studio-native-connections/`.
5. No writes, no database backups, no credential migration, no flags or providers altered.

## Interpretation
`PASS_C1_STUDIO_PG_SHADOW_INTEGRITY` means **only** PostgreSQL invariants are satisfied. It does not mean BEAM parity or global catalog completeness.
`PASS_C1_STUDIO_CONNECTIONS_ACTOR_VISIBLE_PARITY` requires a fresh BEAM source read and exact field+manifest comparison.
If HTTP 500 persists, investigate Core API/BEAM server logs in its own environment (redact credentials); do not cut over or mark checkpoint validated.

Offline self-test:
`voice-auth-backend/.venv-local-full/bin/python scripts/c1_studio_connections_parity_and_next_catalog.py --selftest`
