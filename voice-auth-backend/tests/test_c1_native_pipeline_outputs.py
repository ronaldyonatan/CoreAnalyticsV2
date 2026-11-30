import json
import unittest
import uuid
from unittest.mock import Mock, patch

from flask import Flask
from app.routes import c1_studio_native_outputs_api as api
from app.services.studio_pipeline_pg_outputs import NativePipelineOutputs
from app.services.studio_pipelines import PipelineError
from app.studio_native_runtime import register_native_studio


class NativePipelineOutputTests(unittest.TestCase):
    def setUp(self):
        app = Flask(__name__)
        app.register_blueprint(api.native_outputs_bp)
        self.client = app.test_client()
        env = patch.dict("os.environ", {"C1_STUDIO_NATIVE_PIPELINE_OUTPUTS": "YES_LOCAL_ONLY"})
        env.start()
        self.addCleanup(env.stop)
        self.actor = str(uuid.uuid4())
        self.output = str(uuid.uuid4())

    def test_list_removes_private_metadata(self):
        record = {"output_version_id": self.output, "output_name": "Fixture", "schema_json": "private schema",
                  "storage_path": "private path"}
        with patch.object(api, "_principal", return_value=self.actor), patch.object(api._store, "outputs", return_value=[record]):
            response = self.client.get("/api/studio/native-pipeline-outputs")
        self.assertEqual(response.json["data"], [{"output_version_id": self.output, "output_name": "Fixture"}])
        self.assertEqual(response.headers["Cache-Control"], "no-store")

    def test_preview_uses_same_store_and_rechecks_access(self):
        with patch.object(api, "_principal", return_value=self.actor), patch.object(api, "preview_output", return_value={"rows": []}) as preview:
            response = self.client.get(f"/api/studio/native-pipeline-outputs/{self.output}/preview?page=1")
        self.assertEqual(response.status_code, 200)
        self.assertIs(preview.call_args.kwargs["store"], api._store)
        self.assertTrue(preview.call_args.kwargs["recheck"])

    def test_invalid_pagination_never_reads_storage(self):
        with patch.object(api, "_principal", return_value=self.actor), patch.object(api, "preview_output") as preview:
            self.assertEqual(self.client.get(f"/api/studio/native-pipeline-outputs/{self.output}/preview?page=1&page=2").status_code, 400)
            preview.assert_not_called()

    def test_archive_passes_runtime_fence_only_when_enabled(self):
        app = Flask(__name__)
        register_native_studio(app)
        client = app.test_client()
        url = f"/api/studio/native-pipeline-outputs/{self.output}/archive"
        with patch.object(api, "_principal", return_value=self.actor), \
             patch("app.routes.studio_connections_api.valid_csrf", return_value=False), \
             patch.object(api._store, "archive") as archive:
            self.assertEqual(client.patch(url, json={"action": "ARCHIVE"}).status_code, 403)
            archive.assert_not_called()
        with patch.object(api, "_principal", return_value=self.actor), \
             patch("app.routes.studio_connections_api.valid_csrf", return_value=True), \
             patch.object(api._store, "archive") as archive:
            self.assertEqual(client.patch(url, json={"action": "ARCHIVE"}).status_code, 200)
            archive.assert_called_once_with(self.actor, self.output, restore=False)
            with patch.dict("os.environ", {"C1_STUDIO_NATIVE_PIPELINE_OUTPUTS": ""}):
                self.assertEqual(client.patch(url, json={"action": "ARCHIVE"}).status_code, 423)

    def test_archive_opens_a_write_transaction(self):
        connection = Mock()
        connection.__enter__ = Mock(return_value=connection)
        connection.__exit__ = Mock(return_value=False)
        connection.execute.return_value.fetchone.return_value = ({"success": True, "data": []},)
        with patch("app.services.studio_pipeline_pg_outputs._key", return_value=b"x"*32), \
             patch("app.services.studio_pipeline_pg_outputs.identity_connect", return_value=connection):
            NativePipelineOutputs().archive(self.actor, self.output)
        self.assertEqual(connection.execute.call_args_list[0].args, ("SET TRANSACTION READ WRITE",))

    def test_gateway_denial_is_fail_closed(self):
        connection = Mock()
        connection.__enter__ = Mock(return_value=connection)
        connection.__exit__ = Mock(return_value=False)
        connection.execute.return_value.fetchone.return_value = ({"success":False},)
        with patch("app.services.studio_pipeline_pg_outputs._key", return_value=b"x"*32), \
             patch("app.services.studio_pipeline_pg_outputs.identity_connect", return_value=connection):
            with self.assertRaisesRegex(PipelineError, "PIPELINE_OUTPUT_ACCESS_DENIED"):
                NativePipelineOutputs().output(self.actor, self.output)
