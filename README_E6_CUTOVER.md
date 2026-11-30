# CoreAnalyticsV2 — BEAM → PostgreSQL full-cutover inventory

This package is a **read-only discovery step**, not a production cutover. It contains only one new script; no source replacements, no SQL migration, no role provisioning, and no external connections. It intentionally avoids source bodies, secrets, credentials, and `.env` files.

From `~/CoreAnalyticsV2/voice-auth-backend`:

```bash
python -m py_compile tools/e6_cutover_dependency_inventory.py
python tools/e6_cutover_dependency_inventory.py --root .. --out ~/e6_cutover_inventory.json
```

Review and share `~/e6_cutover_inventory.json` for subsequent patches. Because it lists internal paths and function names, treat it as internal project metadata. The report finds candidate references, not a verified runtime call graph. It does not change BEAM, PostgreSQL, Identity gates, or dashboards.

## Required cutover gates (do not skip)

1. Consolidated inventory of all BEAM API consumers (auth/management/ownership/connections/datasets/pipelines/scheduler/charts/dashboard/voice, including any frontend direct BEAM calls).
2. Native PostgreSQL schemas, migrations, transactions, application-level repository parity, and ownership policies for every consumer.
3. Tested migration of all metadata with stable IDs and dependency integrity, including encrypted credentials via trusted rekey/re-encryption flow.
4. Dedicated writer channel, hardened SQL privileges and session-derived actor; production authentication/CSRF audits, fail-closed access and atomic audit.
5. Shadow reads and differential outputs, canary rollout, reversible provider flags, backup/restore drill, monitoring and freeze window.
6. Only after parity and operational sign-off: route all calls to PostgreSQL, monitor, then decommission BEAM references and credentials in separate release.

**Known status as of E6-E4D3D2:** ownership and connection read paths validated only against isolated test PG; 8 migrated connection candidates need rekey; writer NOLOGIN and HTTP write dormant. Production BEAM remains default. Do not change `session_user` guard or grant the current writer permissions to `coreanalytics_app` to bypass tests.
