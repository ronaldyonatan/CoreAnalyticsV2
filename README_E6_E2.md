# E6-E2 — Native Connections read preview (isolated test only)

This package adds **new files only**. It does not modify Flask routing, BEAM, source connections, or Identity write gates.

## Install

From `~/CoreAnalyticsV2`:

```bash
unzip -n ~/Downloads/CoreAnalyticsV2-E6E2-Connections-Read-Preview.zip -d .
cd voice-auth-backend
PYTHONPATH=. python tools/e6e2_read_preview_contract_test.py
python -m py_compile app/services/studio_connections_pg_read.py

docker exec -i postgres-db psql -U postgres -d coreanalytics_c1_test -v ON_ERROR_STOP=1 < migrations/031_e6e2_connections_read_preview_test.sql
```

## Optional live negative-path integration

Uses environment settings from `.env` (make sure they are loaded in the shell or use the venv dotenv load approach) and **must** point to `coreanalytics_c1_test`. Do not paste passwords in chat.

```bash
CORE_IDENTITY_PG_DATABASE=coreanalytics_c1_test \
E6E2_RUN_LIVE=YES_LOCAL_ONLY PYTHONPATH=. python - <<'PY'
from dotenv import load_dotenv
load_dotenv('.env')
import runpy
runpy.run_path('tools/e6e2_read_preview_contract_test.py', run_name='__main__')
PY
```

The optional test verifies DB connectivity and denial for unknown/inactive actors, not positive runtime access. A separate integration fixture is still required to prove list visibility for active users.

## Security boundaries

- Preview must be explicitly enabled with `STUDIO_CONNECTIONS_PG_PREVIEW_ENABLED=YES_LOCAL_ONLY` and exact test PostgreSQL host/port/db/user settings.
- There is no API registration or live provider switch; all imported connections are `REKEY_REQUIRED` and disabled from use.
- No credential reads, secret exports, or CONNECT/test endpoint. No network connections to source databases.
- Live read behavior relies on the existing `ca_identity.user_group_member`, `ca_studio.object_owner`, `ca_studio.object_share`, and `ca_studio.object_admin_group` configuration.
- Read-only application role gets SELECT only on candidate metadata (no secret columns exist there).
- Rollback migration 031 revokes that SELECT; no tables or user data are deleted.
- This does NOT implement create/edit/activate, credential migration, test connection, or Flask HTTP integration.
