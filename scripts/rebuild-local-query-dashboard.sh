#!/usr/bin/env bash
set -euo pipefail
root=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)
cd "$root"
[[ $(cat .env.native-mode) == STUDIO_COMPOSE_TARGET=1 && $(docker context show) == desktop-linux ]] || { printf '%s\n' 'Docker lokal diperlukan.' >&2; exit 1; }
[[ $(docker inspect coreanalyticsv2-voice-dashboard-1 --format '{{.Config.Image}}') == coreanalytics-dashboard:sql-query-local ]] || { printf '%s\n' 'Image dashboard lokal tidak sesuai.' >&2; exit 1; }
work=$(mktemp -d "${TMPDIR:-/tmp}/coreanalytics-query-ui.XXXXXXXX")
trap 'rm -rf "$work"' EXIT
(cd voice-dashboard && VITE_STUDIO_NATIVE_SQL_QUERY_PREVIEW=YES_LOCAL_ONLY VITE_STUDIO_NATIVE_SQL_QUERY_SAVE=YES_LOCAL_ONLY VITE_STUDIO_NATIVE_SQL_QUERY_CONNECTION_ID=230b28a2-8812-4da6-9a6d-ef061608a8cc bash scripts/build-local-postgres.sh)
cp -R voice-dashboard/dist "$work/dist"
cat > "$work/Dockerfile" <<'DOCKER'
FROM coreanalytics-dashboard:sql-query-local
USER root
RUN rm -rf /usr/share/nginx/html/*
COPY dist/ /usr/share/nginx/html/
RUN chmod -R a+rX /usr/share/nginx/html
DOCKER
docker build --platform linux/amd64 -t coreanalytics-dashboard:sql-query-local "$work"
cat > "$work/compose.yml" <<'YAML'
services:
  voice-dashboard:
    image: coreanalytics-dashboard:sql-query-local
YAML
docker compose --env-file studio-compose.env -f docker-compose.native.yml -f .env.voice-dns.yml -f "$work/compose.yml" up -d --no-deps voice-dashboard
