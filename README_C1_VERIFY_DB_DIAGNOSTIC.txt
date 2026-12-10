CoreAnalyticsV2 C1 --verify --build: PostgreSQL OperationalError diagnostic fix

Background
- Mac test log: isolated PG, worker, backend, frontend, Flask and Vite build all PASS.
- Final live-MAIN stage returned a generic OperationalError. Root cause could not be inferred from redacted output.

Patch
- Changes ONLY scripts/c1_studio_native_complete_one_pass.py.
- For --verify (without --apply/--cutover), verifies the existing MAIN postgres login in READ-ONLY mode BEFORE lengthy QA suites.
- Safe error categories for authentication/refused/timeout/PG_HBA/connection loss. No raw error, DSN, IP or secrets printed.
- One bounded retry for only transient READ-ONLY stage_database OperationalErrors. No retry in apply, cutover or start-local modes.
- Does NOT touch migrations, providers, scheduler, roles, or business data.

Install (from repo root):
  cp scripts/c1_studio_native_complete_one_pass.py scripts/c1_studio_native_complete_one_pass.py.before_db_diag_fix
  unzip -o ~/Downloads/C1-DataStudio-Verify-Build-Postgres-OperationalError-Fix.zip -d .

Run ONE read-only verification (avoid repeating the already-PASS frontend build):
  set -o pipefail
  voice-auth-backend/.venv-local-full/bin/python scripts/c1_studio_native_complete_one_pass.py --verify \
    2>&1 | tee ~/Downloads/CoreAnalyticsV2-C1-Verify-DB-Diagnostic.log

If MAIN_DATABASE_PRECHECK fails, no QA suites run. Inspect error category and correct the environment; do NOT change PostgreSQL grants or password in response to generic error.
If frontend build needs confirming again, run --verify --build (the previous build already PASS).
No database dump or .env files are needed for review.

Deployment
- ZIP contains only one actually modified source and this README.
- The provided runner currently has no automatic patch rollback, but the .before_db_diag_fix copy restores the original script.

Offline tested: Python compilation, safe classifier with mock OperationalError values, ZIP integrity.
Not tested against your live Mac PostgreSQL MAIN.
