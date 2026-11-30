import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch
from uuid import UUID

from flask import Flask
from app.routes import c1_studio_native_pipeline_draft_api as api

PATH = "/api/studio/native-pipeline-drafts"
ACTOR = str(UUID(int=1))
DOCUMENT = {"nodes": [{"id":"input","type":"pipeline","position":{"x":0,"y":0},"data":{"label":"Input Dataset"}}],
            "edges": [], "graph": None}


class PipelineDraftRouteTests(unittest.TestCase):
    def setUp(self):
        app = Flask(__name__)
        app.register_blueprint(api.pipeline_drafts_bp)
        self.client = app.test_client()
        env = patch.dict("os.environ", {"C1_STUDIO_NATIVE_PIPELINE_DRAFTS":"YES_LOCAL_ONLY",
                                        "C1_STUDIO_NATIVE_PIPELINE_RUNTIME":"YES_LOCAL_ONLY"})
        env.start()
        self.addCleanup(env.stop)

    def test_create_validates_and_saves_draft(self):
        with patch.object(api, "_principal", return_value=ACTOR), patch.object(api, "_mutating"), \
             patch.object(api, "gateway") as gateway:
            gateway.return_value = ({"success": True}, 201)
            response = self.client.post(PATH, json={"name":"Example","document":DOCUMENT,"expected_version":0})
        self.assertEqual(response.status_code, 201)
        self.assertEqual(gateway.call_args.args[:2], (ACTOR, "CREATE"))
        self.assertEqual(gateway.call_args.kwargs["document"], DOCUMENT)

    def test_graph_cannot_be_saved_to_draft(self):
        graph = {**DOCUMENT, "graph": {"sources":[{"kind":"dataset"}],"nodes":[],"outputs":[]}}
        with patch.object(api, "_principal", return_value=ACTOR), patch.object(api, "_mutating"), \
             patch.object(api, "validate_document", return_value=graph), patch.object(api, "validate_batch_graph"), patch.object(api, "gateway") as gateway:
            response = self.client.post(PATH, json={"name":"Example","document":graph,"expected_version":0})
        self.assertEqual(response.status_code, 400)
        self.assertEqual(response.json["code"], "PIPELINE_NATIVE_SOURCE_UNAVAILABLE")
        gateway.assert_not_called()

    def test_direct_graph_requires_explicit_trial_flag(self):
        graph = {**DOCUMENT, "graph": {"sources":[{"kind":"dataset"}],"nodes":[],"outputs":[]}}
        with patch.dict("os.environ", {"C1_STUDIO_NATIVE_PIPELINE_DIRECT":"YES_LOCAL_ONLY"}), \
             patch.object(api, "_principal", return_value=ACTOR), patch.object(api, "_mutating"), \
             patch.object(api, "validate_document", return_value=graph), patch.object(api, "validate_batch_graph"), \
             patch.object(api, "gateway", return_value=({"success": True}, 201)) as gateway:
            response = self.client.post(PATH,json={"name":"Example","document":graph,"expected_version":0})
        self.assertEqual(response.status_code,201)
        self.assertEqual(gateway.call_args.kwargs['document'],graph)

    def test_csrf_rejection_prevents_write(self):
        with patch.object(api, "_principal", return_value=ACTOR), patch.object(api, "gateway") as gateway:
            response = self.client.post(PATH, json={"name":"Example","document":DOCUMENT,"expected_version":0})
        self.assertEqual(response.status_code, 403)
        gateway.assert_not_called()

    def test_preview_with_revoked_source_does_not_return_spark_rows(self):
        dataset_id, connection_id = str(UUID(int=2)), str(UUID(int=3))
        graph = {"sources":[{"id":"input","kind":"dataset","dataset_id":dataset_id}],"nodes":[],
                 "outputs":[{"id":"output","name":"Output","input":{"node":"input","port":"main"}}]}
        context = {"connection_id":connection_id,"source":{"schema":"public","name":"source","type":"BASE TABLE"},
                   "restriction":{"protected":True,"column":"label","values":["sample"]}}
        result = {"columns":["label"], "rows":[["sample"]], "has_more":False}
        with patch.dict("os.environ", {"C1_STUDIO_NATIVE_PIPELINE_DIRECT":"YES_LOCAL_ONLY"}), \
             patch.object(api, "_principal", return_value=ACTOR), patch.object(api, "_mutating"), \
             patch.object(api.studio_native_stored, "call", return_value={"success": True, "data": []}), \
             patch.object(api, "sql_dataset_context", return_value=context), \
             patch.object(api, "recheck_sql_dataset", side_effect=PermissionError), \
             patch.object(api, "_runtime_body", return_value={"connector_type":"postgresql"}), \
             patch.object(api, "_target"), patch.object(api, "resolve") as connector, \
             patch.object(api, "spark_graph_preview", return_value=result):
            connector.return_value.preview.return_value = {
                "preview_columns":[{"name":"label"}], "rows":[["sample"]], "has_more":False
            }
            response = self.client.post(f"{PATH}/sample-preview", json=graph)
        self.assertEqual(response.status_code,403)
        self.assertNotIn("rows",response.json)
        self.assertEqual(connector.return_value.preview.call_args.kwargs["row_access"].allowed_values, ("sample",))

    def test_submission_rejects_invalid_or_unauthorized_input_before_database(self):
        with patch.object(api, "_principal", return_value=ACTOR), patch.object(api, "_mutating"), \
             patch.object(api, "identity_connect") as connect:
            response = self.client.post(f"{PATH}/{UUID(int=2)}/runs",
                                        json={"version": True, "request_id": "not-a-uuid"})
        self.assertEqual(response.status_code, 400)
        connect.assert_not_called()

    def test_submission_signs_actor_pipeline_version_and_request(self):
        request_id, pipeline_id = UUID(int=3), UUID(int=2)
        connection = unittest.mock.MagicMock()
        connection.__enter__.return_value = connection
        connection.execute.return_value.fetchone.return_value = ({"success":True,"run_id":str(UUID(int=4)),"status":"QUEUED"},)
        with patch.object(api, "_principal", return_value=ACTOR), patch.object(api, "_mutating"), \
             patch.object(api, "_key", return_value=b"x"*32), patch.object(api, "identity_connect", return_value=connection):
            response = self.client.post(f"{PATH}/{pipeline_id}/runs",
                                        json={"version":2,"request_id":str(request_id)})
        self.assertEqual(response.status_code, 202)
        parameters = connection.execute.call_args.args[1]
        self.assertEqual((parameters[0], parameters[1], parameters[2], parameters[3]),
                         (ACTOR, pipeline_id, 2, request_id))
        self.assertEqual(len(parameters[-1]), 64)

    def test_job_reads_are_signed_and_do_not_expose_unauthorized_runs(self):
        run_id = UUID(int=9)
        connection = unittest.mock.MagicMock()
        connection.__enter__.return_value = connection
        connection.execute.return_value.fetchone.return_value = ({"success":True,"data":[{"run_id":str(run_id),"status":"RUNNING"}]},)
        with patch.object(api, "_principal", return_value=ACTOR), patch.object(api, "_key", return_value=b"x"*32), \
             patch.object(api, "identity_connect", return_value=connection):
            response = self.client.get(f"{PATH}/jobs/{run_id}")
            self.assertEqual(response.status_code, 200)
            self.assertEqual(response.json["data"]["run_id"], str(run_id))
            params = connection.execute.call_args.args[1]
            self.assertEqual((params[0],params[1]), (ACTOR,run_id))
            self.assertEqual(len(params[-1]), 64)
            connection.execute.return_value.fetchone.return_value = ({"success":False},)
            self.assertEqual(self.client.get(f"{PATH}/jobs/{run_id}").status_code, 403)

    def test_job_progress_returns_counts_only_to_the_requester(self):
        run_id = UUID(int=9)
        connection = unittest.mock.MagicMock()
        connection.__enter__.return_value = connection
        connection.execute.return_value.fetchone.return_value = ({
            'success': True, 'data': [{'run_id': str(run_id), 'status': 'RUNNING'}],
        },)
        counts = {'source': {'phase': 'COMPLETE', 'rows': {'main': 10000}},
                  'join': {'phase': 'PROCESSING', 'rows': {}}}
        with tempfile.TemporaryDirectory() as folder, patch.dict('os.environ', {'STUDIO_PIPELINE_PROGRESS_ROOT': folder}), \
             patch.object(api, '_principal', return_value=ACTOR) as principal, \
             patch.object(api, '_key', return_value=b'x'*32), patch.object(api, 'identity_connect', return_value=connection):
            Path(folder, f'.flow-{run_id}.json').write_text(json.dumps({'actor': ACTOR, 'nodes': counts}))
            url = f'{PATH}/jobs/{run_id}?progress=1'
            self.assertEqual(self.client.get(url).json['data']['progress'], counts)
            principal.return_value = str(UUID(int=2))
            self.assertEqual(self.client.get(url).json['data']['progress'], {})
            connection.execute.return_value.fetchone.return_value = ({'success': False},)
            self.assertEqual(self.client.get(url).status_code, 403)

    def test_cancel_requires_csrf_and_signs_run(self):
        run_id = UUID(int=9)
        connection = unittest.mock.MagicMock()
        connection.__enter__.return_value = connection
        connection.execute.return_value.fetchone.return_value = ({"success":True,"run_id":str(run_id),"status":"CANCELLED"},)
        with patch.object(api, "_principal", return_value=ACTOR), patch.object(api, "_key", return_value=b"x"*32), \
             patch.object(api, "identity_connect", return_value=connection):
            self.assertEqual(self.client.post(f"{PATH}/jobs/{run_id}/cancel", json={}).status_code, 403)
            connection.execute.assert_not_called()
            with patch.object(api, "_mutating"):
                self.assertEqual(self.client.post(f"{PATH}/jobs/{run_id}/cancel", json={"other":1}).status_code, 400)
                connection.execute.assert_not_called()
                result = self.client.post(f"{PATH}/jobs/{run_id}/cancel", json={})
            self.assertEqual(result.status_code, 200)
            self.assertEqual(result.json["data"]["status"], "CANCELLED")
            params = connection.execute.call_args.args[1]
            self.assertEqual((params[0],params[1]), (ACTOR,run_id))
            self.assertEqual(len(params[-1]), 64)

    def test_runtime_disabled_blocks_submit_and_cancel(self):
        with patch.dict("os.environ", {"C1_STUDIO_NATIVE_PIPELINE_RUNTIME":""}), \
             patch.object(api, "identity_connect") as connect:
            self.assertEqual(self.client.post(f"{PATH}/{UUID(int=2)}/runs", json={}).status_code, 503)
            self.assertEqual(self.client.post(f"{PATH}/jobs/{UUID(int=9)}/cancel", json={}).status_code, 503)
            connect.assert_not_called()

    def test_archive_and_restore_require_csrf_and_expected_version(self):
        pipeline_id = UUID(int=2)
        url = f"{PATH}/{pipeline_id}/archive"
        with patch.object(api, "_principal", return_value=ACTOR), \
             patch.object(api, "archive_gateway", return_value=({"success": True}, 200)) as gateway:
            self.assertEqual(self.client.post(url, json={"archived": True, "expected_version": 2}).status_code, 403)
            gateway.assert_not_called()
            with patch.object(api, "_mutating"):
                invalid = self.client.post(url, json={"archived": True, "expected_version": True})
                self.assertEqual(invalid.status_code, 400)
                gateway.assert_not_called()
                for archived, action in ((True, "ARCHIVE"), (False, "RESTORE")):
                    response = self.client.post(url, json={"archived": archived, "expected_version": 2})
                    self.assertEqual(response.status_code, 200)
                    gateway.assert_called_once_with(ACTOR, action, pipeline_id, expected_version=2)
                    gateway.reset_mock()

    def test_archive_catalog_is_opt_in(self):
        with patch.object(api, "_principal", return_value=ACTOR), \
             patch.object(api, "gateway", return_value=({"success": True}, 200)) as active, \
             patch.object(api, "archive_gateway", return_value=({"success": True}, 200)) as archive:
            self.assertEqual(self.client.get(PATH).status_code, 200)
            active.assert_called_once_with(ACTOR, "LIST")
            archive.assert_not_called()
            self.assertEqual(self.client.get(f"{PATH}?include_archive=1").status_code, 200)
            archive.assert_called_once_with(ACTOR, "LIST")
