#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
[[ $(cat .env.native-mode) == STUDIO_COMPOSE_TARGET=1 ]] || exit 1
image=$(awk '$1=="parquet-reader" {print $3}' scripts/images-134-windows.lock)
[[ $image =~ ^sha256:[a-f0-9]{64}$ ]] || exit 1
if [[ $# -eq 0 ]]; then set -- 1000000 5000000; fi
for rows in "$@"; do
  docker --context desktop-linux run --rm --pull never --network none --platform linux/amd64 \
    --memory=1800m --memory-swap=1800m --cpus=1 --pids-limit=96 --entrypoint python \
    -e OPENBLAS_NUM_THREADS=1 -e PYTHONPATH=/opt/reader:/tests \
    -v "$PWD/data-studio-worker/reader/tests:/tests:ro" \
    "$image" /tests/benchmark_oss_candidates.py "$rows"
done
