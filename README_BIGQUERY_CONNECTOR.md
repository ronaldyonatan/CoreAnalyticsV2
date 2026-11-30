# CoreAnalyticsV2 — Google BigQuery Connection (read-only v1)

**Scope:** PostgreSQL Native Data Studio > Connections. No existing connection, credential, user, ownership, scheduler, pipeline, or database content is replaced by this package. **Do not use this patch as a production approval.**

## What works in v1

- BigQuery appears under *Cloud* in the Connector Catalog in **Native Connections** (the BEAM/legacy provider does not advertise it).
- Save/edit/rekey, Test Connection, Test & Activate, Owner/Admin gate, and sharing use the existing `ca_studio` gateway and AES-GCM vault. Service Account JSON never appears in GET/list responses.
- Read-only dataset-specific table metadata discovery and bounded table row preview using BigQuery REST APIs. No arbitrary SQL query jobs are submitted.
- Browse shows tables and views, but preview of views is explicitly disabled because it would require a billed query job.
- Existing native Direct Dataset metadata can reference a table; **BigQuery Pipeline, STORED ingest, chart query execution, row-access policies, filter/sort previews, SQL editor, and schedules are NOT implemented by this patch.** Keep all existing scheduler states unchanged.

## Deployment order (local Mac first)

1. Keep an independent, verified backup of `coreanalytics` PostgreSQL database and vault keys. Do not copy Service Account keys into Git, environment variables, Docker images, logs, or chat.
2. Install source patch from ZIP; the installer checks every existing source file against the known handoff version and refuses to overwrite divergent changes. It does not connect to PostgreSQL:

   ```bash
   cd /Users/ronaldyonatan/CoreAnalyticsV2
   unzip -p "$HOME/Downloads/CoreAnalyticsV2-Google-BigQuery-Connection.zip" INSTALL_BIGQUERY_PATCH.py \
     | python3 - "$HOME/Downloads/CoreAnalyticsV2-Google-BigQuery-Connection.zip"
   ```

3. **Review SQL** `voice-auth-backend/migrations/094_c1_native_bigquery_connections.sql`. It changes only the connector type allowlist and replaces the existing signed Connections function with an extended compatible version so encrypted Service Account JSON can fit. Apply only after backup using the privileged PostgreSQL migration account (not the app role):

   ```bash
   docker cp voice-auth-backend/migrations/094_c1_native_bigquery_connections.sql \
      postgres-db:/tmp/094_c1_native_bigquery_connections.sql
   docker exec -it postgres-db psql -U postgres -d coreanalytics \
      -v ON_ERROR_STOP=1 -f /tmp/094_c1_native_bigquery_connections.sql
   ```

4. Native Python trial: install optional dependency into existing local venv:

   ```bash
   voice-auth-backend/.venv-local-full/bin/python -m pip install 'google-cloud-bigquery>=3.25,<4'
   voice-auth-backend/.venv-local-full/bin/python -m unittest discover \
      -s voice-auth-backend/tests -p test_bigquery_connector.py
   ```

   Restart the native runner only if testing on Mac without Docker.

5. Docker local: existing `harbor-images.env`, Compose, PostgreSQL TLS, and secret mounts remain unchanged. Rebuild images affected by **requirements, backend, frontend**:

   ```bash
   docker compose --env-file harbor-images.env -f docker-compose.native.yml \
      -f docker-compose.native-build.yml --profile build \
      build voice-auth-base studio-worker voice-dashboard
   docker compose --env-file harbor-images.env -f docker-compose.native.yml up -d --no-build
   docker compose --env-file harbor-images.env -f docker-compose.native.yml ps -a
   ```

   Existing running PostgreSQL, vault key and Parquet volume must remain unchanged. Verify `docker compose ps`, login, and other connectors before testing BigQuery.

6. Data Studio > Connections > New Connection > BigQuery:

   - **Connection Name:** a unique human-readable name
   - **Google Cloud Project ID:** GCP project containing the dataset
   - **BigQuery Dataset ID:** e.g. `analytics` (one dataset per connection for this release)
   - **Service Account Email:** e.g. `reader@my-project.iam.gserviceaccount.com`
   - **Service Account JSON file:** select the Google Cloud downloaded private key JSON; file contents are not displayed in the UI
   - `Test Connection` then `Save Connection`, then `Test & Activate` in the inspector

## IAM and security

Grant `roles/bigquery.dataViewer` scoped to the selected dataset (includes metadata and table read); do **not** grant BigQuery Admin. No `roles/bigquery.jobUser` is needed for the implemented `tabledata.list` preview, because query jobs are intentionally disabled. Production should prefer a keyless workload identity federation design over long-lived service-account keys when the deployment environment supports it.

The Service Account JSON `token_uri` is restricted to Google's standard OAuth endpoint; the library is never permitted to load credentials from arbitrary paths or Application Default Credentials in this connector. The HTTPS transport toggle is fixed on. The existing Native Connection Vault encrypts stored key JSON; update/rekey requires the existing Owner/Admin permissions.

BigQuery may charge for certain operations/storage/API use; this version deliberately avoids running SQL jobs or performing unbounded exports. Preview shows at most 50 rows per page, 30 supported scalar columns and a maximum of 2,000 pages, with no filters/sort. Listing reads a bounded initial set (max 2,101 tables) and supports searching within that set. Views are listed but not previewed.

## Source compatibility

The ZIP is based on Codex handoff **2026-11-25** plus the supplementary `voice-auth-backend/requirements.txt`. Patches made after that handoff touched `app/config.py` and the Docker Compose file, which this ZIP does **not** modify. If the installer reports `SOURCE_CHANGED`, it has not overwritten source; provide the named non-secret file for an exact merge. The installer makes a timestamped backup outside the repository and is repeatable.

## Verification and limitations

Offline source validation: 3/3 mock BigQuery adapter tests PASS, Python AST PASS, TSX transpile PASS. Actual Google IAM authorization, Google API network access, database migration and end-to-end Docker UI test cannot be verified in this sandbox and must be tested on your Mac.

Official references:
- https://cloud.google.com/bigquery/docs/access-control
- https://cloud.google.com/bigquery/docs/samples/bigquery-client-json-credentials
- https://cloud.google.com/python/docs/reference/bigquery/latest/google.cloud.bigquery.client.Client
