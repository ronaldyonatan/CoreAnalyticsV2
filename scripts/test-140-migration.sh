#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
export DOCKER_CONTEXT=desktop-linux
[[ $(cat .env.native-mode) == STUDIO_COMPOSE_TARGET=1 && $(docker context inspect desktop-linux --format '{{.Endpoints.docker.Host}}') == unix://* ]]
# The local DB predates production's release ledger. Test install and repeat
# within a single rolled-back transaction, without touching real deployment records.
(
  echo 'BEGIN;'
  echo 'CREATE TABLE IF NOT EXISTS ca_studio.native_release_migration(release text PRIMARY KEY, checksum text NOT NULL, installed_at timestamptz NOT NULL DEFAULT now());'
  for pass in 1 2; do
    python3 -B scripts/migration-140.py | sed '/^BEGIN;$/d; /^COMMIT;$/d'
  done
  echo 'ROLLBACK;'
) | docker exec -i postgres-db sh -c 'PGPASSWORD="$POSTGRES_PASSWORD" psql -X -w -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d coreanalytics'
