#!/bin/bash
# Explicit opt-in DEV trial. Install the trial SQL before using this launcher.
set -euo pipefail
script_dir="$(cd "$(dirname "$0")" && pwd)"
export STUDIO_DATASET_ROW_ACCESS_DRAFTS_ENABLED=true
export STUDIO_DATASET_ROW_ACCESS_ENABLED=true
exec bash "$script_dir/start_dataset_query_probe_dev.sh"
