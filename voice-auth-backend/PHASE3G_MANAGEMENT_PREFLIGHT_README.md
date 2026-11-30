# Phase 3G — User & Group Management PostgreSQL preflight

Scope: source inventory and read-only metadata inspection only, in local development. No existing source overwritten.

Run from `~/CoreAnalyticsV2/voice-auth-backend`:

```bash
source ~/CoreAnalyticsV2/.venv/bin/activate
PYTHONPATH=. python tools/phase3g_management_preflight.py
```

Requires `psycopg`, local PostgreSQL `127.0.0.1:5433`, database `coreanalytics`, role `coreanalytics_app`, and password provided via environment or secure prompt. It enforces `default_transaction_read_only=on`.

Reports route names and database table/column names, FK structure, and SELECT/INSERT/UPDATE/DELETE privileges. These are metadata, not actual CRUD tests.

Do not enable PG write flags. Do not change BEAM/SQL Server/Flask 5001/production. Share output (redact any private identifiers if present) for Phase 3G implementation mapping.
