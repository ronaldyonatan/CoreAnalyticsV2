#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/.."
exec bash scripts/deploy-production-nd-access.sh "${1:---check}" --workspace
