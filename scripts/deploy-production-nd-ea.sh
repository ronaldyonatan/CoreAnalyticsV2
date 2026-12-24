#!/bin/bash
# Only update the already provisioned, dedicated PT from the verified admin release.
set -euo pipefail
cd "$(dirname "$0")/.."
exec bash scripts/deploy-production-nd-access.sh "${1:---check}" --architecture
