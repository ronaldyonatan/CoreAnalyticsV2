# E6-E4D3D2: Writer transport feasibility and fail-closed boundary

This is a *pre-provisioning* step, not a working write executor. No existing files are overwritten. No credentials or roles are created. BEAM remains the active provider.

## Why this step is necessary

Migration 035 created `coreanalytics_connections_writer NOLOGIN`. Its `SECURITY DEFINER` procedure `ca_studio.e6e4d3d_write_test` checks `session_user = 'coreanalytics_connections_writer'`. An ordinary TCP connection authenticated as a different login role cannot satisfy this, even if it belongs to the NOLOGIN group. `SET ROLE` changes `current_user`, **not** `session_user`. Within `SECURITY DEFINER`, `current_user` is the function owner. Consequently creating a second login role and granting it membership alone is not a working solution. Do not enable LOGIN on the original role or restore EXECUTE to `coreanalytics_app`.

## Run on the Mac

```bash
cd ~/CoreAnalyticsV2
unzip -n ~/Downloads/CoreAnalyticsV2-E6E4D3D2-Writer-Boundary-Feasibility.zip -d .
cd voice-auth-backend
PYTHONPATH=. python tools/e6e4d3d2_boundary_contract_test.py
docker exec -i postgres-db psql -U postgres -d coreanalytics_c1_test -v ON_ERROR_STOP=1 < tools/e6e4d3d2_writer_provisioning_preflight.sql
```

Expected SQL record: `writer_can_login=f`, `function_uses_session_user=t`, `app_can_execute=f`, `writer_can_execute=t`. Treat this as a **design blocker** for live provisioning, not a test failure. Preflight is read-only.

## Safe next migration design

1. Define distinct runtime LOGIN principal with a non-exported secret, restricted to the isolated test database and appropriate host-based access controls.
2. Replace the impossible `session_user=NOLOGIN` guard in a **new, audited test-only RPC**, with a guard anchored to a *specific, dedicated login principal*. Preserve the existing NOLOGIN role and the revocation on the old RPC. No public EXECUTE grants.
3. Restrict access to the RPC to that login alone; use separate backend-only credentials; verify it cannot access unrelated schemas or bypass authorization. A leaked dedicated login credential would still let an adversary spoof `p_actor` with the current SQL shape, so don't claim database-level impersonation resistance.
4. Bind `actor` to a verified server-side session in a single API-to-executor flow; separately validate CSRF, object owner and active status, and connector payloads. Avoid importing a client-generated `TrustedActor` as an authentication proof: the dataclass is only a fail-closed placeholder, not a security primitive.
5. Test atomic create/update/rekey/deactivate and audit with synthetic data, then add secret management/rotation and proof of cleanup before HTTP registration.

## Scope

Only the new Python boundary, its offline test, and a read-only database preflight are included. Existing database state is unchanged.
