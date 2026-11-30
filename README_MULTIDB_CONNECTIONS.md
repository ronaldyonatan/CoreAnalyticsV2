# CoreAnalyticsV2 — Phase 1 Multi-Database Connections

Scope: Native Connections UI, real connection-test implementation, encrypted save and Test & Activate through existing native gateway. Azure SQL Database (SQL authentication only), MySQL and MariaDB. All four new cloud/relational connectors including BigQuery are pending live validation. No fabricated success, no production deployment.

## Install
Prerequisite: original Google BigQuery source patch installed. If not installed, install it from its separate ZIP first. This ZIP contains only changes relative to that patch. Guarded installer verifies source SHA-256, backs up replaced files and rolls back on write failure. From repository root:

    unzip -p "$HOME/Downloads/CoreAnalyticsV2-Phase1-MultiDatabase-Connections.zip" INSTALL_MULTIDB_PATCH.py | python3 - "$HOME/Downloads/CoreAnalyticsV2-Phase1-MultiDatabase-Connections.zip"

Review migration 095. Back up PostgreSQL and vault/signing keys using existing secure backup workflow. Apply migration 094 if not already applied, then 095; 095 checks the exact PostgreSQL function body from 094 or matching 095, so it refuses unknown baseline. Use privileged migrator on local coreanalytics only. Never apply 094 after 095. No data rows are updated by 095; existing grants and signed function rules are retained, TLS required for new connectors.

    docker cp voice-auth-backend/migrations/095_c1_native_multidb_connections.sql postgres-db:/tmp/095_c1_native_multidb_connections.sql
    docker exec -it postgres-db psql -U postgres -d coreanalytics -v ON_ERROR_STOP=1 -f /tmp/095_c1_native_multidb_connections.sql

Build from repository root using actual Mac source (handoff lacks Dockerfiles):

    docker compose --env-file harbor-images.env -f docker-compose.native.yml -f docker-compose.native-build.yml --profile build build voice-auth-base studio-worker voice-dashboard
    docker compose --env-file harbor-images.env -f docker-compose.native.yml up -d --no-build --no-deps voice-auth voice-dashboard
    docker compose --env-file harbor-images.env -f docker-compose.native.yml ps -a

Restart only application and dashboard services; scheduler and worker are intentionally not restarted. No schedules changed. Do not push images to Harbor.

Open http://127.0.0.1:8080, Data Studio > Connections > New Connection. Catalog should show Microsoft Azure SQL Database (Cloud), MySQL and MariaDB (Database), and BigQuery (Cloud), with Pending validation labels. Click each to check form without credentials. Ports: Azure SQL 1433; MySQL/MariaDB 3306; BigQuery 443 hidden in form. TLS required. Do not save dummy credentials or test without real access.

## Current scope & limitations
- Azure SQL: ODBC Driver 18 reuses existing SQL Server implementation, public Azure SQL hostname suffix .database.windows.net, SQL username/password only, verified TLS, existing DNS/IP/port policy. Azure connection policy Proxy is recommended for pinned-IP design; actual Azure routing, firewall and certificate behavior need live validation. Use outbound firewall controls; do not relax host allowlist.
- MySQL/MariaDB: PyMySQL >=1.1.1,<1.2, public CA roots from certifi, hostname validation, numeric pinned socket, TLS required before authentication, read-only session and bounded socket read/write timeouts. Custom CA, Entra, cloud token authentication, TLS exceptions and dedicated query-timeout settings not implemented. Private source permissions follow existing SQL host policy. Separate port env keys STUDIO_MYSQL_ALLOWED_PORTS and STUDIO_MARIADB_ALLOWED_PORTS default to 3306. Do not change existing .env until a real target requires allowlisting.
- Read-only browse/preview API adapters: metadata, tables/views, 50 rows per page, max 30 scalar preview columns; no filters, sort or row policy. Only existing owner/admin-authorized source routes can access them. MySQL and MariaDB preview order is not guaranteed. No saved datasets, no SQL editor, no ETL/worker binding, no scheduler, no incremental ingest, no CDC for these three connectors. Dataset picker excludes them. Discovery/preview UI workflow outside Connections is deferred; API logic is implemented for future tests. Existing BigQuery limits unchanged.
- Accounts must be least privilege/read-only; SQL Server ApplicationIntent is not an authorization barrier. Database views and server-side behavior still need trusted source configuration.
- Offline results: 6 new adapter unit tests and 3 previous BigQuery tests passed with pyodbc import stub, mocked source connections and no network. Python AST parse and TSX transpile passed. Real PyMySQL/ODBC TLS handshake, Flask integration, migration execution, full TypeScript build and Docker UI have not been tested here. Run on Mac with real runtime dependencies.
