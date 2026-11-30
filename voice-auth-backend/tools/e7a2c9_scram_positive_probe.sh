#!/usr/bin/env bash
# E7-A2C9 — interactive SCRAM positive authentication probe.
# No source database writes, no HBA changes, no secret capture.
set -euo pipefail

ROLE="${1:-}"
DB="${2:-coreanalytics_c1_test}"
CONTAINER="${PG_CONTAINER:-postgres-db}"

case "$ROLE" in
  postgres|coreanalytics_app|coreanalytics_migrator) ;;
  *) echo "Usage: bash $0 {postgres|coreanalytics_app|coreanalytics_migrator} [coreanalytics_c1_test]" >&2; exit 2 ;;
esac
if [[ "$DB" != "coreanalytics_c1_test" ]]; then
  echo "BLOCKED: probe limited to coreanalytics_c1_test" >&2
  exit 2
fi
if ! command -v docker >/dev/null 2>&1; then
  echo "BLOCKED: docker not found" >&2
  exit 2
fi

# Require a TTY because psql -W must prompt for the password securely.
if [[ ! -t 0 ]]; then
  echo "BLOCKED: requires interactive terminal; do not pipe passwords" >&2
  exit 2
fi

echo "E7-A2C9 interactive SCRAM check for role: $ROLE"
echo "Database: $DB; container: $CONTAINER"
echo "Password is entered into psql prompt; do not paste it into chat or shell arguments."
echo "Non-loopback container TCP endpoint is used to avoid local TRUST rules."

docker exec -it -e PROBE_ROLE="$ROLE" -e PROBE_DB="$DB" "$CONTAINER" sh -ec '
  # Only accept routable, non-loopback IPv4 on container itself.
  host_ip="$(hostname -i | tr " " "\n" | grep -E "^[0-9]+\.[0-9]+\.[0-9]+\.[0-9]+$" | grep -v -E "^(127|0)\." | head -1)"
  if [ -z "$host_ip" ]; then
    echo "BLOCKED: no non-loopback IPv4 address" >&2
    exit 2
  fi
  echo "TCP target: $host_ip:5432"
  # -W requests a password prompt. Password is never included in process args.
  # -X ignores any ~/.psqlrc. The query only displays metadata.
  psql -X -W -h "$host_ip" -p 5432 -U "$PROBE_ROLE" -d "$PROBE_DB" -v ON_ERROR_STOP=1 -Atc \
    "SELECT CASE WHEN inet_client_addr() IS NOT NULL AND inet_client_addr() NOT IN (inet '\''127.0.0.1'\'', inet '\''::1'\'') THEN '\''PASS: non-loopback TCP authentication succeeded'\'' ELSE '\''FAIL: not non-loopback TCP'\'' END, current_user, current_database(), inet_client_addr()::text;"
'
