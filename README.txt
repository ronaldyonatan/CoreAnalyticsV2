C1 Data Studio Connections - Safe BEAM source error classifier

Purpose: Update ONLY the existing source-side Connections shadow-import runner.
Previous execution stopped at CoreApiError before backup, before any migration writes.
This update never changes Core API client code, .env, migrations, frontend, or DB schema.

How to apply (Mac):
  cd ~/CoreAnalyticsV2 && \
  cp scripts/c1_studio_connections_shadow_import.py \
     scripts/c1_studio_connections_shadow_import.py.before_beam_error_fix && \
  unzip -o ~/Downloads/C1-DataStudio-Connections-BEAM-Safe-Diagnostics-Fix.zip -d . && \
  voice-auth-backend/.venv-local-full/bin/python \
     scripts/c1_studio_connections_shadow_import.py --apply

Behavior:
- After PostgreSQL read-only preflight, it uses the existing Core API client's BEAM
  connection-list method exactly as before. The method's debug stdout/stderr is muted.
- If this raises CoreApiError, performs ONE additional READ-only request to the
  same BEAM Mode with the existing session; prints only HTTP status, sanitized
  categorical codes and envelope shape. Never prints source data, URL, request
  headers, connection details, raw error prose, or secrets.
- On any source error: fail closed BEFORE backup and BEFORE DB writes.
- On success: original importer continues, with original explicit confirmation,
  custom-format verified backup, transactional import, fail-closed runtime grants.

Expected diagnostic output on source error, e.g.:
  BEAM READ DIAGNOSTIC (safe codes only): CLIENT_UNCLASSIFIED | HTTP_500 | ROW_FAILURE | CATEGORY_SOURCE_SQL_SCHEMA_MISMATCH
  STOP_C1_STUDIO_CONNECTIONS_SHADOW: BEAM_CONNECTION_LIST_GATEWAY_FAILED_NO_IMPORT

If source still fails, copy ONLY the diagnostic lines and STOP line back to chat.
Do NOT paste .env, endpoint URL, raw BEAM response, database dumps, secrets, or
connection catalog. We must correct the source-side gateway or credentials,
not bypass object access or invent source data.

Offline check:
  voice-auth-backend/.venv-local-full/bin/python \
    scripts/c1_studio_connections_shadow_import.py --selftest

The patch modifies only scripts/c1_studio_connections_shadow_import.py.
