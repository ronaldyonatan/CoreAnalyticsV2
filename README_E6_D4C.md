# E6-D4C — UUID-based administrator authorization (isolated test only)

Package has **only new files**; the installer makes a hash-guarded one-line-query change to the already installed E6-B PostgreSQL read provider. Other existing files remain untouched.

Safety: Existing BEAM provider default remains unchanged. No environment flags, frontend or running backend services altered. PostgreSQL migration restricted to `coreanalytics_c1_test` and grants app role only SELECT on a small runtime admin map.

From repo root:
```
unzip -n ~/Downloads/CoreAnalyticsV2-E6D4C-Admin-Authorization-Candidate.zip -d .
cd voice-auth-backend
python tools/install_e6d4c.py
python tools/e6d4c_role_contract_test.py
python -m py_compile app/services/studio_object_access_pg_read.py

docker exec -i postgres-db psql -U postgres -d coreanalytics_c1_test -v ON_ERROR_STOP=1 < migrations/029_e6d4c_admin_group_runtime_test.sql

docker exec -i postgres-db psql -U postgres -d coreanalytics_c1_test -v ON_ERROR_STOP=1 < tools/e6d4c_admin_authorization_rollback_test.sql
```

Test uses an uncommitted new actor and temporarily activates the fixture admin group *inside one transaction*, then rolls back. It checks the exact authorization SQL under `coreanalytics_app` database role, but **does not yet test Flask GET/CHECK**. Keep all provider switches OFF in running backends.

To rollback the new mapping table ONLY (test DB):
```
docker exec -i postgres-db psql -U postgres -d coreanalytics_c1_test -v ON_ERROR_STOP=1 < migrations/029_e6d4c_admin_group_runtime_test_rollback.sql
```
To restore local Python file, after stopping test code using it, use the backup created by installer (do not overwrite unrelated work).
