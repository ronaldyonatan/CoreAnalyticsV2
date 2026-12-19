#!/usr/bin/env bash
# The shared launcher defaults to local verification. No SSH until --preflight or --deploy.
set -euo pipefail
cd "$(dirname "$0")/.."
if [[ $# -gt 1 || ! ${1:---check} =~ ^--(check|preflight|deploy)$ ]]; then
  echo 'Usage: bash scripts/deploy-production-134-groups.sh [--check|--preflight|--deploy]' >&2
  exit 2
fi
exec bash scripts/deploy-production-134-windows.sh --groups-only "${1:---check}"
