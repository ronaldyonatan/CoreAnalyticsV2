# CoreAnalyticsV2 C1 — BEAM Ownership AccessError diagnostics (Connections shadow import)

This patch replaces ONLY `scripts/c1_studio_connections_shadow_import.py`. It adds complete fail-closed diagnostics to the path that was missing from the prior fix: **signed BEAM Ownership GET**. The prior script caught `CoreApiError` when reading the Connections catalog, but did not catch the distinct `AccessError` raised by `studio_object_access.execute()`.

## Execution

```bash
cd ~/CoreAnalyticsV2 && \
cp scripts/c1_studio_connections_shadow_import.py scripts/c1_studio_connections_shadow_import.py.before_ownership_fix && \
unzip -o ~/Downloads/C1-DataStudio-Connections-Ownership-AccessError-Fix.zip -d . && \
voice-auth-backend/.venv-local-full/bin/python scripts/c1_studio_connections_shadow_import.py --apply
```

The script is not meant to be run again if shadow import has already succeeded. Existing preflight prevents import into populated `ca_studio` tables. Use **no Docker application containers**: local Flask/React remain native Mac; only Postgres is in Docker. No changes to `.env`, BEAM SQL, Flask, frontend, migration DDL or PostgreSQL permissions.

On source failure, look for:
- `PASS_C1_BEAM_CONNECTION_LIST_RECEIVED: count=N`: catalog retrieval succeeded.
- `BEAM OWNERSHIP ACCESS DIAGNOSTIC ... code=...`: ownership failure identified; `checked` is aggregate progress, not an object ID.
- `BEAM OWNERSHIP GET DIAGNOSTIC ... HTTP_* / CODE_*`: a **single secondary signed read** only when the first ownership response lacked useful HTTP details. This extra GET may be audited by BEAM, but does not request a mutation operation.
- `STOP_C1_STUDIO_CONNECTIONS_SHADOW: BEAM_OWNERSHIP_GET_FAILED_NO_IMPORT`: no backup/import.

**Interpretation**:
- `OBJECT_NOT_REGISTERED`: ownership record absent in source. Do not fabricate owner from CreatedBy or enable the importer to skip it. Fix source ownership integrity explicitly after reviewing data.
- `OBJECT_ACCESS_DENIED`, `OBJECT_ACCESS_ACTOR_INACTIVE`, `OWNER_REQUIRED`: source admin/ownership authorization mismatch; check permissions, not the PG foundation.
- `BEAM_OWNERSHIP_UNAVAILABLE`, `OBJECT_ACCESS_GATEWAY_DISABLED`: source Ownership API/SQL RPC is inaccessible. Inspect HTTP and safe code categories; avoid changing security flags blindly.
- `OWNERSHIP_PROVIDER_NOT_BEAM_DO_NOT_CHANGE_ENV_BLINDLY`: local config is not using signed BEAM Ownership provider. Stop; do not force a provider switch without analysis.

Any response code not in the source-defined allowlist prints `SUPPRESSED`; raw error strings, hostnames, passwords, HMAC signatures, source objects or IDs are never printed. PostgreSQL shadow remains unchanged until all source records pass checks, explicit consent, full private backup and one atomic transaction. No API provider switch or WRITE fence change occurs.

Security note: **do not upload** `.env`, log files containing secrets, source catalogs, or `.dump` backups. Only paste the diagnostic markers to chat.
