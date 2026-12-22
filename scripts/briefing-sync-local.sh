#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/.."
[[ "$(cat .env.native-mode)" == STUDIO_COMPOSE_TARGET=1 ]] || exit 1
[[ "$(docker context inspect desktop-linux --format '{{.Endpoints.docker.Host}}')" == unix://* ]] || exit 1
mkdir -p .release-backups/idx-local
export BRIEFING_DNS1="$(scutil --dns | awk '/nameserver\[0\]/{print $3;exit}')"
export BRIEFING_DNS2="$(scutil --dns | awk '/nameserver\[1\]/{print $3;exit}')"
: "${BRIEFING_DNS1:?DNS lokal tidak tersedia}"
export BRIEFING_DNS2="${BRIEFING_DNS2:-$BRIEFING_DNS1}"
mounts=$(docker --context desktop-linux inspect --format '{{json .Mounts}}' coreanalyticsv2-historical-validation-worker-1)
host_path() {
  python3 -c 'import json,sys;print(next(i["Source"] for i in json.load(sys.stdin) if i["Destination"]==sys.argv[1]))' "$1" <<< "$mounts"
}
export STUDIO_HISTORICAL_AUDIT_HOST_PATH="$(host_path /var/lib/coreanalytics/audit)"
export STUDIO_HISTORICAL_SCRATCH_HOST_PATH="$(host_path /tmp)"
compose=(docker --context desktop-linux compose -p coreanalyticsv2 --env-file studio-compose.env
  -f docker-compose.native.yml -f .env.voice-dns.yml -f docker-compose.historical-validation.local.yml
  -f .release-backups/forensic-windows-local/compose.json -f .release-backups/pg-pool-local/compose.json
  -f .release-backups/pg-pool-local/scheduler.yml -f .release-backups/pg-pool-local/group-create/compose.json
  -f .release-backups/pg-pool-local/menu-access/compose.json -f docker-compose.briefing.local.yml)
case "${1:-}" in
  --presentation) "${compose[@]}" -f docker-compose.presentation.local.yml up -d --pull never --no-deps voice-auth voice-dashboard dataset-health-worker dataset-health-reader data-alert-worker organization-studio-worker ;;
  --worker) "${compose[@]}" up -d --pull never --no-deps briefing-sync ;;
  --lasik) "${compose[@]}" up -d --force-recreate --pull never --no-deps briefing-lasik ;;
  --apply) "${compose[@]}" up -d --pull never --no-deps briefing-sync briefing-lasik voice-dashboard ;;
  --status) "${compose[@]}" ps briefing-sync briefing-lasik voice-dashboard; "${compose[@]}" logs --tail 12 briefing-sync briefing-lasik ;;
  *) echo 'Use --worker, --lasik, --apply or --status'; exit 2 ;;
esac
