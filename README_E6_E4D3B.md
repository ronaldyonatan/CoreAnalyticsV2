# E6-E4D3B – Trusted write boundary preflight (no HTTP write enabled)

This patch fixes the exact 13-argument `e6e4b_write_test` signature in migration 034 and its verifier and adds a read-only inspection of other SECURITY DEFINER routines. Only three existing/new files are included; `server.py`, backend services, frontend, and production DB remain unchanged.

The function was verified on test DB as:
`ca_studio.e6e4b_write_test(uuid,text,uuid,text,text,text,integer,text,text,text,smallint,bytea,bytea)`.

## Install

From `~/CoreAnalyticsV2`:

```bash
unzip -o ~/Downloads/CoreAnalyticsV2-E6E4D3B-Write-Boundary-Preflight.zip -d .
cd voice-auth-backend
```

## Execute (only test DB)

```bash
docker exec -i postgres-db psql -U postgres -d coreanalytics_c1_test -v ON_ERROR_STOP=1 < migrations/034_e6e4d3a_revoke_actor_spoof_write_test.sql
docker exec -i postgres-db psql -U postgres -d coreanalytics_c1_test -v ON_ERROR_STOP=1 < tools/e6e4d3a_verify_boundary.sql
docker exec -i postgres-db psql -U postgres -d coreanalytics_c1_test -v ON_ERROR_STOP=1 < tools/e6e4d3b_write_surface_preflight.sql
```

The last SQL deliberately **reports** effective app permissions of other SECURITY DEFINER routines; it is not a proof of total absence of escalation. Review any `app_can_execute = t`, especially on write-like functions, before granting native write capabilities.

## Next implementation gate

No write API is provided by this patch. The existing SQL function accepts an untrusted arbitrary `p_actor` UUID and must remain non-executable by `coreanalytics_app`. Do not restore EXECUTE grants, do not register a write endpoint, do not use a superuser connection from Flask. A trusted write path requires an independent least-privilege identity design, session-bound actor, CSRF policy, and database-side enforcement (e.g. dedicated authenticated service boundary with restricted RPC, never actor UUID alone). Test-only simulated sessions are not end-to-end authentication.
