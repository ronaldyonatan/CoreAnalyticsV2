"""Run the real native batch driver with synthetic fixed input in temporary storage."""
import json
import os
import subprocess
import tempfile
import unittest
import uuid
from pathlib import Path
from unittest.mock import patch

from app.services.studio_dispatcher import Dispatcher
from app.services.studio_pipeline_pg_worker import PipelinePgWorker
from tests.test_studio_pipelines import document


class NativeDispatcherFixedInputTests(unittest.TestCase):
    def test_fixed_input_reaches_parquet_and_completes_queue_adapter(self):
        root = Path(__file__).resolve().parents[2]
        driver_python = root / "data-studio-worker/.venv/bin/python"
        driver_script = root / "data-studio-worker/run_batch.py"
        if not driver_python.is_file():
            self.skipTest("existing native worker environment unavailable")

        worker_id = str(uuid.uuid4())
        run_id = str(uuid.uuid4())
        actor = str(uuid.uuid4())
        pipeline_id = str(uuid.uuid4())
        rows = [None, (run_id, 1, actor, pipeline_id, 1), (document(),)]
        completed = []

        class Result:
            def __init__(self, value):
                self.value = value
            def fetchone(self):
                return self.value

        class FakeConnection:
            def __enter__(self):
                return self
            def __exit__(self, *args):
                return False
            def execute(self, query, params):
                if "c1_pipeline_heartbeat" in query:
                    return Result((False,))
                if "c1_pipeline_complete" in query:
                    completed.append(params)
                    return Result((params[3],))
                return Result(rows.pop(0))

        store = PipelinePgWorker(FakeConnection)
        with tempfile.TemporaryDirectory(prefix="c1-pipeline-test-") as directory:
            env = {
                "STUDIO_BATCH_DRIVER_MODE": "local",
                "STUDIO_BATCH_LOCAL_PYTHON": str(driver_python),
                "STUDIO_BATCH_LOCAL_SCRIPT": str(driver_script),
                "STUDIO_SPARK_MASTER": "local[2]",
                "STUDIO_BATCH_STORAGE_ROOT": directory,
                "JAVA_HOME": "/opt/homebrew/opt/openjdk@17",
            }
            worker = Dispatcher(store=store, root=directory, authorize_owner=lambda _: None,
                                binder=lambda owner, run, graph: {"run_id": run, **graph},
                                timeout=120, heartbeat_seconds=1)
            worker.worker_id = worker_id
            with patch.dict(os.environ, env), patch("app.services.studio_object_access.require_access"):
                self.assertTrue(worker.once())
            self.assertEqual(len(completed), 1)
            self.assertEqual(completed[0][3], "SUCCEEDED")
            manifest = json.loads((Path(directory) / run_id / "manifest.json").read_text())
            self.assertEqual(manifest["outputs"][0]["row_count"], 1)
            output = Path(directory) / run_id / "output-0"
            self.assertTrue(output.is_dir())
            check = subprocess.run(
                [str(driver_python), "-c",
                 "import pyarrow.parquet as pq,sys; t=pq.read_table(sys.argv[1]); "
                 "assert t.column_names == ['A'] and t.to_pylist() == [{'A':'x'}]", str(output)],
                capture_output=True, text=True, timeout=30,
            )
            self.assertEqual(check.returncode, 0, check.stderr)
