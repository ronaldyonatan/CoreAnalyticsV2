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
    cp voice-auth-backend/app/services/presentation_designer.py "$stage/app/services/"
    chmod 644 "$stage"/app/*/*.py
    cat > "$stage/Dockerfile" <<'EOF'
FROM coreanalytics-voice-auth:menu-access-local
COPY app/ /app/app/
EOF
    docker build --platform linux/amd64 --network none --pull=false -t coreanalytics-voice-auth:presentation-local "$stage" ;;
  --ui)
    (cd voice-dashboard && VITE_STUDIO_PRESENTATION_DESIGNER=YES_LOCAL_ONLY VITE_STUDIO_DATASET_REFRESH=YES_LOCAL_ONLY VITE_STUDIO_FORENSIC_WINDOWS=YES_LOCAL_ONLY bash scripts/build-local-postgres.sh)
    printf '%s\n' 'FROM coreanalytics-dashboard:briefing-qa-fit-local' 'RUN rm -rf /usr/share/nginx/html/assets' 'COPY . /usr/share/nginx/html/' | docker build --platform linux/amd64 --network none --pull=false -t coreanalytics-dashboard:presentation-local -f - voice-dashboard/dist ;;
  --apply)
    ip=$(docker exec coreanalyticsv2-voice-auth-1 python -c "from app.services.identity_pg_connection import identity_connect
with identity_connect(application_name='presentation_local') as conn:
    row=conn.execute('select current_database(), current_user, inet_server_addr()').fetchone()
    assert row[:2]==('coreanalytics','coreanalytics_app')
    print(row[2])")
    [[ -n $ip && " $(docker inspect postgres-db --format '{{range .NetworkSettings.Networks}}{{.IPAddress}} {{end}}')" == *" $ip "* ]]
    docker exec -i postgres-db sh -c 'PGPASSWORD="$POSTGRES_PASSWORD" psql -X -w -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d coreanalytics' < voice-auth-backend/migrations/126_local_presentation_designer.sql
    bash scripts/briefing-sync-local.sh --presentation ;;
  --status) docker ps --filter name=coreanalyticsv2-voice --format '{{.Names}} {{.Image}} {{.Status}}' ;;
  *) exit 2 ;;
esac
