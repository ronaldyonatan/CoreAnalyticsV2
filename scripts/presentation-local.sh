#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/.."
export DOCKER_CONTEXT=desktop-linux
[[ $(cat .env.native-mode) == STUDIO_COMPOSE_TARGET=1 && $(docker context inspect desktop-linux --format '{{.Endpoints.docker.Host}}') == unix://* ]]
stage=$(mktemp -d /tmp/ca-presentation.XXXXXXXX)
trap 'rm -rf "$stage"' EXIT
case "${1:---status}" in
  --api)
    mkdir -p "$stage/app/routes" "$stage/app/services"
    cp voice-auth-backend/app/studio_native_runtime.py "$stage/app/"
    chmod 644 "$stage/app/studio_native_runtime.py"
    cp voice-auth-backend/app/routes/enterprise_architecture_api.py "$stage/app/routes/"
    cp voice-auth-backend/app/services/studio_lineage.py voice-auth-backend/app/services/saved_analysis.py voice-auth-backend/app/services/dataset_analyze.py "$stage/app/services/"
    cp voice-auth-backend/app/services/presentation_designer.py voice-auth-backend/app/services/studio_dashboard_designer.py "$stage/app/services/"
    cp voice-auth-backend/app/routes/studio_dataset_refresh_api.py "$stage/app/routes/"
    cp voice-auth-backend/app/routes/data_notifications_api.py "$stage/app/routes/"
    cp voice-auth-backend/app/routes/local_organizations.py voice-auth-backend/app/routes/local_organization_studio.py voice-auth-backend/app/routes/local_studio_tools.py voice-auth-backend/app/routes/local_studio_worker.py voice-auth-backend/app/routes/local_organization_dashboards.py "$stage/app/routes/"
    cp voice-auth-backend/app/routes/local_organization_analysis.py "$stage/app/routes/"
    cp voice-auth-backend/app/routes/local_studio_bridge.py "$stage/app/routes/"
    cp voice-auth-backend/app/routes/local_saas_admin.py "$stage/app/routes/"
    mkdir "$stage/analysis"
    cp data-studio-worker/reader/{dataset_analyze,historical_artifact_lock,historical_diff,parquet_reader}.py scripts/organization_analyze.py "$stage/analysis/"
    chmod 644 "$stage"/analysis/*.py
    cp voice-auth-backend/app/services/studio_native_query_policy.py voice-auth-backend/app/services/studio_native_sqlserver_preview{,_runner}.py "$stage/app/services/"
    cp voice-auth-backend/app/services/data_notifications.py voice-auth-backend/app/services/local_quota_delivery.py voice-auth-backend/app/services/local_org_recovery.py "$stage/app/services/"
    cp voice-auth-backend/app/services/notification_card.py "$stage/app/services/"
    cp voice-dashboard/img/logo.png "$stage/app/services/notification-logo.png"
    chmod 644 "$stage/app/services/notification-logo.png"
    cp voice-auth-backend/app/routes/c1_studio_native_{connections,access}_api.py "$stage/app/routes/"
    cp voice-auth-backend/app/services/studio_menu_access.py "$stage/app/services/"
    chmod 644 "$stage"/app/*/*.py
    cat > "$stage/Dockerfile" <<'EOF'
FROM coreanalytics-historical-reader:channel-local AS analysis
# Keep the reader's DuckDB binary with its own interpreter. No registry or pip downloads.
RUN mkdir -p /opt/analysis/bin /opt/analysis/lib/python3.12 && \
    cp /usr/local/bin/python3.12 /opt/analysis/bin/ && \
    cp -a /usr/local/lib/libpython3.12.so* /opt/analysis/lib/ && \
    cd /usr/local/lib/python3.12 && \
    for f in *; do if [ "$f" != site-packages ]; then cp -a "$f" /opt/analysis/lib/python3.12/; fi; done && \
    mkdir /opt/analysis/lib/python3.12/site-packages && cd site-packages && \
    cp -a _duckdb*.so duckdb duckdb-*.dist-info flask werkzeug jinja2 markupsafe itsdangerous blinker click /opt/analysis/lib/python3.12/site-packages/
# Isolate the reader's libc and dynamic linker from the older API base.
RUN mkdir -p /opt/analysis/runtime && \
    ldd /usr/local/bin/python3.12 /usr/local/lib/python3.12/lib-dynload/*.so /usr/local/lib/python3.12/site-packages/_duckdb*.so | \
    awk '$2=="=>" && $3 ~ /^\/lib/ {print $3}' | sort -u | xargs -r cp -L -t /opt/analysis/runtime && \
    cp -L /lib64/ld-linux-x86-64.so.2 /opt/analysis/runtime/ld.so
FROM coreanalytics-voice-auth:menu-access-local AS codec
# Spark uses its bundled native codec from the read-only image, not noexec /tmp.
RUN python -c "import pathlib,zipfile,pyspark; jar=next(pathlib.Path(pyspark.__file__).parent.glob('jars/snappy-java*.jar')); pathlib.Path('/opt/libsnappyjava.so').write_bytes(zipfile.ZipFile(jar).read('org/xerial/snappy/native/Linux/x86_64/libsnappyjava.so'))"
FROM scratch AS bundle
COPY --from=codec /opt/libsnappyjava.so /opt/libsnappyjava.so
COPY app/ /app/app/
COPY --from=analysis /opt/analysis /opt/analysis
COPY analysis/ /opt/analysis/lib/python3.12/site-packages/
FROM coreanalytics-voice-auth:menu-access-local
COPY --from=bundle / /
EOF
    docker build --platform linux/amd64 --network none --pull=false -t coreanalytics-voice-auth:presentation-local "$stage"
    docker run --platform linux/amd64 --rm --network none --read-only --tmpfs /tmp --entrypoint /opt/analysis/runtime/ld.so coreanalytics-voice-auth:presentation-local --library-path /opt/analysis/lib:/opt/analysis/runtime /opt/analysis/bin/python3.12 -I -B -c "import organization_analyze,duckdb; assert duckdb.sql('select 1').fetchall()==[(1,)]"  ;;
  --ui)
    (cd voice-dashboard && VITE_LOCAL_ORGANIZATIONS=YES_LOCAL_ONLY VITE_STUDIO_PRESENTATION_DESIGNER=YES_LOCAL_ONLY VITE_STUDIO_DATASET_REFRESH=YES_LOCAL_ONLY VITE_STUDIO_FORENSIC_WINDOWS=YES_LOCAL_ONLY bash scripts/build-local-postgres.sh)
    printf '%s\n' 'FROM coreanalytics-dashboard:briefing-qa-fit-local' 'RUN rm -rf /usr/share/nginx/html/assets' 'COPY . /usr/share/nginx/html/' | docker build --platform linux/amd64 --network none --pull=false -t coreanalytics-dashboard:presentation-local -f - voice-dashboard/dist ;;
  --apply|--alerts|--organizations)
    ip=$(docker exec coreanalyticsv2-voice-auth-1 python -c "from app.services.identity_pg_connection import identity_connect
with identity_connect(application_name='presentation_local') as conn:
    row=conn.execute('select current_database(), current_user, inet_server_addr()').fetchone()
    assert row[:2]==('coreanalytics','coreanalytics_app')
    print(row[2])")
    [[ -n $ip && " $(docker inspect postgres-db --format '{{range .NetworkSettings.Networks}}{{.IPAddress}} {{end}}')" == *" $ip "* ]]
    if [[ "$1" == --organizations ]]; then
      docker exec -i postgres-db sh -c 'PGPASSWORD="$POSTGRES_PASSWORD" psql -X -w -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d coreanalytics' < voice-auth-backend/migrations/133_local_organizations.sql
      docker exec -i postgres-db sh -c 'PGPASSWORD="$POSTGRES_PASSWORD" psql -X -w -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d coreanalytics' < voice-auth-backend/migrations/134_local_tenant_registry.sql
      docker exec -i postgres-db sh -c 'PGPASSWORD="$POSTGRES_PASSWORD" psql -X -w -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d coreanalytics' < voice-auth-backend/migrations/135_local_organization_access.sql
      docker exec -i postgres-db sh -c 'PGPASSWORD="$POSTGRES_PASSWORD" psql -X -w -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d coreanalytics' < voice-auth-backend/migrations/136_local_organization_studio.sql
      docker exec -i postgres-db sh -c 'PGPASSWORD="$POSTGRES_PASSWORD" psql -X -w -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d coreanalytics' < voice-auth-backend/migrations/137_local_studio_tools.sql
      docker exec -i postgres-db sh -c 'PGPASSWORD="$POSTGRES_PASSWORD" psql -X -w -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d coreanalytics' < voice-auth-backend/migrations/138_local_organization_dashboards.sql
      docker exec -i postgres-db sh -c 'PGPASSWORD="$POSTGRES_PASSWORD" psql -X -w -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d coreanalytics' < voice-auth-backend/migrations/139_local_organization_analysis.sql
      docker exec -i postgres-db sh -c 'PGPASSWORD="$POSTGRES_PASSWORD" psql -X -w -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d coreanalytics' < voice-auth-backend/migrations/140_local_studio_bridge.sql
      docker exec -i postgres-db sh -c 'PGPASSWORD="$POSTGRES_PASSWORD" psql -X -w -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d coreanalytics' < voice-auth-backend/migrations/141_local_saas_admin.sql
      docker exec -i postgres-db sh -c 'PGPASSWORD="$POSTGRES_PASSWORD" psql -X -w -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d coreanalytics' < voice-auth-backend/migrations/142_local_organization_quotas.sql
      docker exec -i postgres-db sh -c 'PGPASSWORD="$POSTGRES_PASSWORD" psql -X -w -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d coreanalytics' < voice-auth-backend/migrations/143_local_quota_delivery.sql
      docker exec -i postgres-db sh -c 'PGPASSWORD="$POSTGRES_PASSWORD" psql -X -w -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d coreanalytics' < voice-auth-backend/migrations/144_local_organization_recovery.sql
      docker exec -i postgres-db sh -c 'PGPASSWORD="$POSTGRES_PASSWORD" psql -X -w -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d coreanalytics' < voice-auth-backend/migrations/145_local_single_pt.sql
      docker exec -i postgres-db sh -c 'PGPASSWORD="$POSTGRES_PASSWORD" psql -X -w -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d coreanalytics' < voice-auth-backend/migrations/146_local_organization_domains.sql
      docker exec -i postgres-db sh -c 'PGPASSWORD="$POSTGRES_PASSWORD" psql -X -w -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d coreanalytics' < voice-auth-backend/migrations/147_local_internal_admin.sql
      exit
    fi
    if [[ "$1" == --alerts ]]; then
      docker exec -i postgres-db sh -c 'PGPASSWORD="$POSTGRES_PASSWORD" psql -X -w -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d coreanalytics' < voice-auth-backend/migrations/132_local_data_notifications.sql
      exit
    fi
    docker exec -i postgres-db sh -c 'PGPASSWORD="$POSTGRES_PASSWORD" psql -X -w -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d coreanalytics' < voice-auth-backend/migrations/126_local_presentation_designer.sql
    docker exec -i postgres-db sh -c 'PGPASSWORD="$POSTGRES_PASSWORD" psql -X -w -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d coreanalytics' < voice-auth-backend/migrations/127_local_dataset_health.sql
    docker exec -i postgres-db sh -c 'PGPASSWORD="$POSTGRES_PASSWORD" psql -X -w -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d coreanalytics' < voice-auth-backend/migrations/128_local_dataset_analysis.sql
    docker exec -i postgres-db sh -c 'PGPASSWORD="$POSTGRES_PASSWORD" psql -X -w -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d coreanalytics' < voice-auth-backend/migrations/129_local_connection_sharing.sql
    docker exec -i postgres-db sh -c 'PGPASSWORD="$POSTGRES_PASSWORD" psql -X -w -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d coreanalytics' < voice-auth-backend/migrations/130_local_source_transfer.sql
    docker exec -i postgres-db sh -c 'PGPASSWORD="$POSTGRES_PASSWORD" psql -X -w -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d coreanalytics' < voice-auth-backend/migrations/131_local_lineage.sql
    bash scripts/presentation-local.sh --alerts
    bash scripts/presentation-local.sh --organizations
    bash scripts/briefing-sync-local.sh --presentation ;;
  --status) docker ps --filter name=coreanalyticsv2-voice --format '{{.Names}} {{.Image}} {{.Status}}' ;;
  *) exit 2 ;;
esac
