#!/usr/bin/env bash
set -euo pipefail

root=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)
selector="$root/.env.native-mode"
if [[ ! -r "$selector" ]]; then
    printf 'File pemilih mode tidak dapat dibaca: %s\n' "$selector" >&2
    exit 1
fi

mode=$(<"$selector")
case "$mode" in
    STUDIO_COMPOSE_TARGET=1) env_file="$root/studio-compose.env" ;;
    STUDIO_COMPOSE_TARGET=2) env_file="$root/studio-compose-prod.env" ;;
    *) printf 'Isi .env.native-mode dengan STUDIO_COMPOSE_TARGET=1 atau STUDIO_COMPOSE_TARGET=2.\n' >&2; exit 2 ;;
esac

if [[ ! -r "$env_file" ]]; then
    printf 'File konfigurasi tidak dapat dibaca: %s\n' "$env_file" >&2
    exit 1
fi

cd -- "$root"
if [[ "$mode" == STUDIO_COMPOSE_TARGET=2 ]]; then
    exec docker compose -p coreanalytics-native --env-file "$env_file" \
        -f docker-compose.native.yml -f docker-compose.native.prod.yml "$@"
fi
exec docker compose --env-file "$env_file" -f docker-compose.native.yml "$@"
