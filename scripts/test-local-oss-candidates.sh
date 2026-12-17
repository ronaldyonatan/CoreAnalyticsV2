#!/usr/bin/env bash
# Only synthetic fixtures and local images. Never use the deployment profile.
set -euo pipefail
cd "$(dirname "$0")/.."
export DOCKER_CONTEXT=desktop-linux TEST_STORAGE=loopback-oss TEST_OSS_CANDIDATES=1
tag=oss-candidates-local
if [[ ${TEST_RELEASE_IMAGES:-0} == 1 ]]; then
  bash scripts/deploy-production-134-windows.sh --check
  tag=candidate
else
  python3 scripts/build-local-oss-candidates.py
fi

docker_run=(docker --context desktop-linux run --rm --network none --pull never --platform linux/amd64
  --entrypoint python -e TEST_STORAGE -e TEST_OSS_CANDIDATES
  -v "$PWD/data-studio-worker/reader/tests:/oss:ro" -v "$PWD/scripts:/scripts:ro"
  -v "$PWD/voice-auth-backend/tests:/tests:ro")
reader=coreanalytics-windows-parquet-reader:$tag
worker=coreanalytics-windows-studio-worker:$tag
api=coreanalytics-windows-studio-api:$tag

"${docker_run[@]}" -e PYTHONPATH=/opt/reader:/oss "$reader" -m unittest \
  test_oss_storage test_historical_validation_store test_historical_validation_worker \
  test_historical_diff test_historical_window_candidate test_historical_endpoint
"${docker_run[@]}" -e PYTHONPATH=/opt/reader "$reader" /scripts/test_probe_oss_131.py
"${docker_run[@]}" -e PYTHONPATH=/tests:/oss "$worker" -m unittest \
  test_studio_forensic_window_worker test_studio_historical_window_query test_core_pg_pool_profiles
"${docker_run[@]}" -e PYTHONPATH=/tests -e CORE_API_URL=https://fixture.invalid \
  -e BEAM_X_CONNECTION=fixture -e BEAM_X_TOKEN=fixture "$api" -m unittest test_studio_historical_validation

"${docker_run[@]}" -i -e PYTHONPATH=/oss "$worker" - <<'PY'
import runpy, tempfile
from pathlib import Path
from oss_loopback import loopback_storage
deleted = []
with loopback_storage(delete_log=deleted) as (storage, objects), tempfile.TemporaryDirectory() as tmp:
    assert runpy.run_path('/scripts/probe-oss-131.py')['probe_release_134'](storage) == 'ok'
    runpy.run_path('/scripts/probe-window-oss-134.py')['probe'](storage, Path(tmp))
    assert not objects and len(deleted) == 9
    print('PASS: temporary probe keys only, no leftovers')
PY

"${docker_run[@]}" -i --hostname localhost -w /opt/studio-worker -e PYTHONPATH=/oss -e SPARK_LOCAL_IP=127.0.0.1 \
  -e STUDIO_PARQUET_STORAGE=oss -e STUDIO_BATCH_OSS_CANDIDATE=1 "$worker" - <<'PY'
import tempfile, uuid
from unittest.mock import patch
from pathlib import Path
from pyspark.sql import SparkSession
from app.batch_storage import publish_outputs
from oss_loopback import loopback_storage
from oss_parquet_storage import manifest_digest
spark = SparkSession.builder.master('local[1]').appName('oss-fixture').config('spark.ui.enabled','false').getOrCreate()
try:
    deleted = []
    with loopback_storage(delete_log=deleted) as (storage, objects), tempfile.TemporaryDirectory() as tmp:
        run = str(uuid.uuid4())
        with patch('oss_parquet_storage.configured_storage',return_value=storage):
            publish_outputs(tmp, run, [{'id':'output','name':'fixture','frame':spark.range(5)}])
        manifest = storage.candidates().manifest(run)
        assert storage.manifest(run) is None and manifest['outputs'][0]['row_count'] == 5
        storage.promote_candidate(run,manifest_digest(manifest))
        storage.retire_dataset_output(run)
        assert deleted and storage.manifest(run) == manifest and not any('/_candidates/' in k for k in objects)
        storage.download_output(manifest,manifest['outputs'][0],Path(tmp)/'active')
        assert spark.read.parquet(tmp+'/active').count() == 5
        print('PASS: full Spark candidate and active read after cleanup')
finally:
    spark.stop()
PY
python3 scripts/test-isolated-historical-worker.py
python3 scripts/test-release-134-windows.py ReleaseTest.test_read_only_oss_info \
  ReleaseTest.test_delete_denied_blocks_migration_and_switch
