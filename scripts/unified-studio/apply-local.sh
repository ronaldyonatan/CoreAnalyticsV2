#!/usr/bin/env bash
# Apply local web services. The quota option also updates the local alert worker.
set -euo pipefail
cd "$(dirname "$0")/../.."
export DOCKER_CONTEXT=desktop-linux
[[ "$(cat .env.native-mode)" == STUDIO_COMPOSE_TARGET=1 && "$(docker context inspect desktop-linux --format '{{.Endpoints.docker.Host}}')" == unix://* ]] || exit 1
BRIEFING_DNS1="$(scutil --dns | awk '/nameserver\[0\]/{if (!seen++) print $3}')"
BRIEFING_DNS2="$(scutil --dns | awk '/nameserver\[1\]/{if (!seen++) print $3}')"
: "${BRIEFING_DNS1:?DNS lokal tidak tersedia}"
export BRIEFING_DNS1 BRIEFING_DNS2="${BRIEFING_DNS2:-$BRIEFING_DNS1}"
mounts=$(docker inspect --format '{{json .Mounts}}' coreanalyticsv2-historical-validation-worker-1)
host_path() {
  python3 -c 'import json,sys;print(next(i["Source"] for i in json.load(sys.stdin) if i["Destination"]==sys.argv[1]))' "$1" <<< "$mounts"
}
STUDIO_HISTORICAL_AUDIT_HOST_PATH="$(host_path /var/lib/coreanalytics/audit)"
STUDIO_HISTORICAL_SCRATCH_HOST_PATH="$(host_path /tmp)"
export STUDIO_HISTORICAL_AUDIT_HOST_PATH STUDIO_HISTORICAL_SCRATCH_HOST_PATH
# Reuse the same operator-approved file across local web and worker updates.
policy="$PWD/.release-backups/unified-local/sql-query-logins.json"
if [[ -z "${CORE_LOCAL_QUERY_POLICY:-}" && -f "$policy" ]]; then
  export CORE_LOCAL_QUERY_POLICY="$policy"
fi
if [[ -n "${CORE_LOCAL_QUERY_POLICY:-}" && ! -f "$CORE_LOCAL_QUERY_POLICY" ]]; then
  echo "Berkas persetujuan SQL lokal tidak ditemukan." >&2
  exit 1
fi
compose=(docker --context desktop-linux compose -p coreanalyticsv2 --env-file studio-compose.env
  -f docker-compose.native.yml -f .env.voice-dns.yml -f docker-compose.historical-validation.local.yml
  -f .release-backups/forensic-windows-local/compose.json -f .release-backups/pg-pool-local/compose.json
  -f .release-backups/pg-pool-local/scheduler.yml -f .release-backups/pg-pool-local/group-create/compose.json
  -f .release-backups/pg-pool-local/menu-access/compose.json -f docker-compose.briefing.local.yml
  -f docker-compose.presentation.local.yml -f docker-compose.unified.local.yml)
"${compose[@]}" config --quiet
services=(voice-auth voice-dashboard)
case "${1:-}" in
  '') python3 -B scripts/unified-studio/shared.py ;;
  --dashboard-only) services=(voice-dashboard) ;;
  --with-alerts) services+=(data-alert-worker) ;;
  --with-query-worker)
    # Keep the worker's existing JDBC guard and storage stack, replacing only the local source binding.
    stage=$(mktemp -d /tmp/ca-query-worker.XXXXXXXX)
    trap 'rm -rf "$stage"' EXIT
    cp data-studio-worker/app/batch_sources.py voice-auth-backend/app/services/studio_native_query_policy.py "$stage/"
    docker build --platform linux/amd64 --network none --pull=false -t coreanalytics-studio-worker:sql-policy-local \
      -f scripts/unified-studio/Dockerfile.sql-policy "$stage"
    jobs=$(docker exec -i postgres-db sh -c 'PGPASSWORD="$POSTGRES_PASSWORD" psql -X -w -U "$POSTGRES_USER" -d coreanalytics -At -v ON_ERROR_STOP=1' <<'SQL'
SELECT count(*) FROM ca_studio.job_run WHERE run_status IN ('RUNNING','QUEUED');
SQL
    )
    [[ "$jobs" == 0 ]] || { echo "Worker masih sibuk. Coba kembali setelah antrean selesai."; exit 1; }
    services+=(studio-worker) ;;
  --with-files)
    db=(docker exec -i postgres-db sh -c 'PGPASSWORD="$POSTGRES_PASSWORD" psql -X -w -U "$POSTGRES_USER" -d coreanalytics -At -v ON_ERROR_STOP=1')
    jobs=$("${db[@]}" <<'SQL'
SELECT count(*) FROM ca_studio.job_run WHERE run_status IN ('RUNNING','QUEUED');
SQL
    )
    [[ "$jobs" == 0 ]] || { echo "Worker masih sibuk."; exit 1; }
    "${db[@]}" < voice-auth-backend/migrations/149_native_pipeline_file_sources.sql
    services+=(studio-worker) ;;
  --web-only) ;; # Existing shared plane, migrations already applied.
  *) echo 'Usage: apply-local.sh [--web-only|--with-files|--with-alerts|--with-query-worker]' >&2; exit 2 ;;
esac
"${compose[@]}" up -d --pull never --no-deps "${services[@]}"
curl --retry 30 --retry-delay 2 --retry-all-errors -fsS -H 'Origin: http://localhost:8080' -H 'X-Core-Organization: local' -H 'Content-Type: application/json' -d '{}' http://localhost:8080/voice-api/api/local-org/session
curl -fsS http://localhost:8080/ | cmp - voice-dashboard/dist/index.html
