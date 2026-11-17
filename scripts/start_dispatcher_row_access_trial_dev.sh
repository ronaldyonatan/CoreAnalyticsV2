#!/bin/bash
# Use instead of the existing dispatcher launcher during a row-filter trial.
set -euo pipefail
script_dir="$(cd "$(dirname "$0")" && pwd)"
export STUDIO_DATASET_ROW_ACCESS_ENABLED=true
exec bash "$script_dir/../start_dispatcher_local.sh"
