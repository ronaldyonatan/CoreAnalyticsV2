#!/usr/bin/env bash
set -euo pipefail
root=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)
cd "$root"
if [[ $(cat .env.native-mode) != STUDIO_COMPOSE_TARGET=1 ]]; then
  printf '%s\n' 'Preview hanya dapat dijalankan dengan mode Docker lokal.' >&2
  exit 1
fi
if [[ $(docker context show) != desktop-linux ]]; then
  printf '%s\n' 'Konteks Docker bukan desktop-linux; operasi dibatalkan.' >&2
  exit 1
fi
auth_image=$(docker inspect coreanalyticsv2-voice-auth-1 --format '{{.Config.Image}}')
dashboard_image=$(docker inspect coreanalyticsv2-voice-dashboard-1 --format '{{.Config.Image}}')
if [[ "$auth_image" != coreanalytics-voice-auth:ea-postgres-local && "$auth_image" != coreanalytics-voice-auth:sql-preview-local ]] || \
   [[ "$dashboard_image" != coreanalytics-dashboard:ea-postgres-local && "$dashboard_image" != coreanalytics-dashboard:sql-preview-local ]]; then
  printf '%s\n' 'Image container lokal tidak cocok dengan baseline; operasi dibatalkan.' >&2
  exit 1
fi
work=$(mktemp -d "${TMPDIR:-/tmp}/coreanalytics-query-preview.XXXXXXXX")
trap 'rm -rf "$work"' EXIT
mkdir -p "$work/backend" "$work/frontend"
cp voice-auth-backend/app/routes/c1_studio_native_connections_api.py "$work/backend/"
cp voice-auth-backend/app/studio_native_runtime.py "$work/backend/"
cp voice-auth-backend/app/services/studio_native_query_policy.py voice-auth-backend/app/services/studio_source_query_sqlserver.py "$work/backend/"
cp voice-auth-backend/app/services/studio_native_sqlserver_preview.py "$work/backend/"
cp voice-auth-backend/app/services/studio_native_sqlserver_preview_runner.py "$work/backend/"
cat > "$work/backend/Dockerfile" <<'DOCKER'
FROM coreanalytics-voice-auth:ea-postgres-local
COPY studio_native_runtime.py /app/app/
COPY c1_studio_native_connections_api.py /app/app/routes/
COPY studio_native_query_policy.py studio_source_query_sqlserver.py studio_native_sqlserver_preview.py studio_native_sqlserver_preview_runner.py /app/app/services/
DOCKER
docker build --platform linux/amd64 -t coreanalytics-voice-auth:sql-preview-local "$work/backend"
(cd voice-dashboard && VITE_STUDIO_NATIVE_SQL_QUERY_PREVIEW=YES_LOCAL_ONLY bash scripts/build-local-postgres.sh)
cp -R voice-dashboard/dist "$work/frontend/dist"
cat > "$work/frontend/Dockerfile" <<'DOCKER'
FROM coreanalytics-dashboard:ea-postgres-local
USER root
RUN rm -rf /usr/share/nginx/html/*
COPY dist/ /usr/share/nginx/html/
RUN chmod -R a+rX /usr/share/nginx/html
DOCKER
docker build --platform linux/amd64 -t coreanalytics-dashboard:sql-preview-local "$work/frontend"
cat > "$work/preview.yml" <<'YAML'
services:
  voice-auth:
    image: coreanalytics-voice-auth:sql-preview-local
    environment:
      C1_STUDIO_NATIVE_SQL_QUERY_PREVIEW: YES_LOCAL_ONLY
  voice-dashboard:
    image: coreanalytics-dashboard:sql-preview-local
YAML
docker compose --env-file studio-compose.env -f docker-compose.native.yml -f .env.voice-dns.yml -f "$work/preview.yml" up -d --no-deps voice-auth voice-dashboard
printf '%s\n' 'Preview SQL tersedia di localhost:8080. Penyimpanan dataset SQL belum tersedia.'
