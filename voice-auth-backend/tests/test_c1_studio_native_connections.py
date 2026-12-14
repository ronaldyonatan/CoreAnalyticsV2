from concurrent.futures import ThreadPoolExecutor
import os
from pathlib import Path
import subprocess
import sys
import unittest
from unittest.mock import patch
from uuid import UUID

from cryptography.hazmat.primitives.ciphers.aead import AESGCM
from flask import Flask

from app.connectors import postgresql_adapter, registry, sqlserver, typesense_adapter
from app.routes import c1_studio_native_connections_api as api


PATH = "/api/studio/native-connections"
ACTOR = str(UUID(int=1))
BODY = {
    "connector_type": "postgresql", "connection_name": "Native test", "server_host": "localhost",
    "database_name": "isolated", "login_username": "readonly", "password": "fixture-only",
}


class NativeConnectionsTests(unittest.TestCase):
    def setUp(self):
        app = Flask(__name__)
        app.register_blueprint(api.native_connections_bp)
        self.client = app.test_client()
        enabled = patch.dict(os.environ, {"C1_STUDIO_NATIVE_CONNECTIONS_ENABLED": "YES_LOCAL_ONLY"})
        enabled.start()
        self.addCleanup(enabled.stop)

    def test_anonymous_request_does_not_consult_beam(self):
        with patch.object(api, "current_session") as session:
            self.assertEqual(self.client.get(PATH).status_code, 401)
            self.assertEqual(self.client.post(PATH, json=BODY).status_code, 401)
            session.assert_not_called()

    def test_dashboard_sharing_lookup_uses_native_access_gateway(self):
        dashboard_id = UUID(int=87)
        url = f"{PATH}/sharing/DASHBOARD/{dashboard_id}"
        with patch.object(api, "_principal", return_value=ACTOR), \
             patch.object(api, "_key", return_value=b"x" * 32), \
             patch.object(api, "identity_connect") as connect:
            conn = connect.return_value.__enter__.return_value
            conn.execute.return_value.fetchone.return_value = ({"success": True, "data": {"effective_role": "OWNER"}},)
            response = self.client.get(url)
            self.assertEqual(response.status_code, 200)
            self.assertEqual(response.get_json()["data"]["effective_role"], "OWNER")
            self.assertEqual(conn.execute.call_args.args[1][:3], (ACTOR, "DASHBOARD", dashboard_id))

    def test_stored_refresh_requires_csrf_and_validates_request_id(self):
        dataset_id, request_id = UUID(int=61), UUID(int=7)
        url = f"{PATH}/stored-datasets/{dataset_id}/refresh"
        self.assertEqual(self.client.post(url, json={}).status_code, 401)
        with patch.dict(os.environ, {"C1_STUDIO_NATIVE_PIPELINE_DIRECT": "YES_LOCAL_ONLY"}), \
             patch.object(api, "_principal", return_value=ACTOR), \
             patch("app.routes.studio_connections_api.valid_csrf", side_effect=[False, True, True]), \
             patch.object(api.studio_native_stored, "call", return_value={"success": True, "data": {}}) as call:
            self.assertEqual(self.client.post(url, json={"request_id": str(request_id)}).status_code, 403)
            self.assertEqual(self.client.post(url, json={"request_id": "invalid"}).status_code, 400)
            self.assertEqual(self.client.post(url, json={"request_id": str(request_id)}).status_code, 202)
            call.assert_called_once_with(ACTOR, "REFRESH", dataset_id, fields={"request_id": str(request_id)})

    def test_stored_job_detail_uses_session_actor_and_exact_run(self):
        run = UUID(int=62)
        url = f"{PATH}/stored-jobs/{run}"
        with patch.dict(os.environ, {"C1_STUDIO_NATIVE_PIPELINE_DIRECT": "YES_LOCAL_ONLY"}), \
             patch.object(api, "identity_connect") as connect:
            self.assertEqual(self.client.get(url).status_code, 401)
            connect.assert_not_called()
            conn = connect.return_value.__enter__.return_value
            pending = {"run_id": str(run), "status": "QUEUED"}
            conn.execute.return_value.fetchone.return_value = ({"success": True, "data": [pending]},)
            with patch.object(api, "_principal", return_value=ACTOR), patch.object(api, "_key", return_value=b"x" * 32):
                self.assertEqual(self.client.get(url).get_json()["data"], pending)
            self.assertEqual(conn.execute.call_args.args[1][:2], (ACTOR, run))

    def test_dataset_settings_require_csrf_and_pass_validated_version(self):
        url = f"{PATH}/datasets/{UUID(int=61)}/settings"
        with patch.object(api, "_principal", return_value=ACTOR), \
             patch("app.routes.studio_connections_api.valid_csrf", side_effect=[False, True, True]), \
             patch.object(api, "dataset_management", return_value={"success": True}) as manage:
            self.assertEqual(self.client.patch(url, json={"action": "ARCHIVE", "expected_version": 2}).status_code, 403)
            self.assertEqual(self.client.patch(url, json={"action": "ARCHIVE", "expected_version": True}).status_code, 400)
            manage.assert_not_called()
            response = self.client.patch(url, json={"action": "ARCHIVE", "expected_version": 2})
            self.assertEqual(response.status_code, 200)
            manage.assert_called_once_with(ACTOR, "ARCHIVE", UUID(int=61), expected_version=2)

    def test_concurrent_capabilities_include_all_connectors(self):
        app = self.client.application
        with patch.object(api, "_principal", return_value=ACTOR), patch.object(registry, "_REGISTRY", {}):
            def request_capabilities(_):
                with app.test_client() as client:
                    response = client.get(f"{PATH}/connector-capabilities")
                    self.assertEqual(response.status_code, 200)
                    return response.get_json()["data"]

            with ThreadPoolExecutor(max_workers=8) as workers:
                for catalog in workers.map(request_capabilities, range(16)):
                    self.assertEqual(set(catalog), {"postgresql", "sqlserver", "typesense", "bigquery", "azure_sql", "mysql", "mariadb", "redshift"})
                    self.assertTrue(all("test" in capabilities for capabilities in catalog.values()))

    def test_typesense_trial_permission_is_exact_scoped_and_http_explicit(self):
        target = typesense_adapter.make_target({'server_host':'172.16.20.49','server_port':8108,
                                                'password':'fixture','encrypt_transport':False})
        other = typesense_adapter.make_target({'server_host':'172.16.20.49','server_port':8109,
                                               'password':'fixture','encrypt_transport':False})
        other_tls = typesense_adapter.make_target({'server_host':'172.16.20.49','server_port':8109,
                                                   'password':'fixture','encrypt_transport':True})
        env = {'STUDIO_TYPESENSE_ALLOWED_NETWORKS':'','STUDIO_TYPESENSE_HTTP_ALLOWED_ENDPOINTS':'',
               'C1_STUDIO_NATIVE_TYPESENSE_ENDPOINTS':'172.16.20.49:8108',
               'C1_STUDIO_NATIVE_TYPESENSE_HTTP_ENDPOINTS':'172.16.20.49:8108'}
        addresses = [(2, 1, 6, '', ('172.16.20.49', 8108))]
        with patch.dict(os.environ, env), patch('socket.getaddrinfo',return_value=addresses):
            with self.assertRaisesRegex(ValueError,'TYPESENSE_HTTP_NOT_ALLOWED'):
                typesense_adapter.validate_target(target)
            with api._source_policy():
                self.assertIs(typesense_adapter.validate_target(target),target)
                with self.assertRaisesRegex(ValueError,'TYPESENSE_HTTP_NOT_ALLOWED'):
                    typesense_adapter.validate_target(other)
                with self.assertRaisesRegex(ValueError,'TYPESENSE_HOST_BLOCKED'):
                    typesense_adapter.validate_target(other_tls)
                with ThreadPoolExecutor(max_workers=1) as worker:
                    future=worker.submit(typesense_adapter.validate_target,target)
                    with self.assertRaisesRegex(ValueError,'TYPESENSE_HTTP_NOT_ALLOWED'):future.result()
            with self.assertRaisesRegex(ValueError,'TYPESENSE_HTTP_NOT_ALLOWED'):
                typesense_adapter.validate_target(target)
            with patch.dict(os.environ, {'C1_STUDIO_NATIVE_TYPESENSE_HTTP_ENDPOINTS':''}):
                with api._source_policy(), self.assertRaisesRegex(ValueError,'TYPESENSE_HTTP_NOT_ALLOWED'):
                    typesense_adapter.validate_target(target)

    def test_typesense_trial_rejects_invalid_or_unmatched_endpoints(self):
        for allowed, plaintext in ((['127.0.0.1:8108'],[]), (['172.16.20.49:8108'],['172.16.20.49:8109'])):
            with self.subTest(allowed=allowed,plaintext=plaintext), self.assertRaisesRegex(ValueError,'TYPESENSE_TRIAL_ENDPOINT_INVALID'):
                with typesense_adapter.trial_typesense_endpoints(allowed,http_endpoints=plaintext): pass

    def test_launcher_rejects_unmatched_http_and_nonprivate_endpoint_before_start(self):
        script=Path(__file__).resolve().parents[2]/'scripts/c1_studio_native_complete_one_pass.py'
        for args in (['--allow-typesense-host','127.0.0.1:8108'],
                     ['--connections-trial','--allow-typesense-http','172.16.20.49:8108']):
            result=subprocess.run([sys.executable,str(script),*args],capture_output=True,text=True)
            self.assertNotEqual(result.returncode,0)
            self.assertIn('error:',result.stderr)

    def test_typesense_connection_and_source_browse_use_trial_policy(self):
        target={'connector_type':'typesense','connection_name':'Fixture','server_host':'172.16.20.49',
                'server_port':8108,'password':'fixture','encrypt_transport':False}
        env={'STUDIO_TYPESENSE_ALLOWED_NETWORKS':'','STUDIO_TYPESENSE_HTTP_ALLOWED_ENDPOINTS':'',
             'C1_STUDIO_NATIVE_TYPESENSE_ENDPOINTS':'172.16.20.49:8108',
             'C1_STUDIO_NATIVE_TYPESENSE_HTTP_ENDPOINTS':'172.16.20.49:8108'}
        records=[(2,1,6,'',('172.16.20.49',8108))]
        with patch.dict(os.environ,env),patch('socket.getaddrinfo',return_value=records), \
             patch.object(api,'_principal',return_value=ACTOR),patch.object(api,'_mutating'), \
             patch.object(typesense_adapter.TypesenseDestination,'test_connection',return_value={'status':'CONNECTED'}), \
             patch.object(typesense_adapter.TypesenseDestination,'collections',return_value=[{'name':'fixture'}]), \
             patch.object(api,'runtime_call',side_effect=[{'success':True,'version':1},{'success':True}]), \
             patch.object(api,'_runtime_body',return_value=target):
            self.assertEqual(self.client.post(f'{PATH}/test',json=target).status_code,200)
            result=self.client.get(f'{PATH}/{UUID(int=2)}/sources')
        self.assertEqual(result.status_code,200)
        self.assertEqual(result.json['data']['items'],[{'schema':'typesense','name':'fixture','type':'BASE TABLE'}])

    def test_typesense_native_dataset_preview_uses_collection_and_rechecks_access(self):
        target={'connector_type':'typesense','server_host':'172.16.20.49','server_port':8108,
                'password':'fixture','encrypt_transport':False}
        env={'STUDIO_TYPESENSE_ALLOWED_NETWORKS':'','STUDIO_TYPESENSE_HTTP_ALLOWED_ENDPOINTS':'',
             'C1_STUDIO_NATIVE_TYPESENSE_ENDPOINTS':'172.16.20.49:8108',
             'C1_STUDIO_NATIVE_TYPESENSE_HTTP_ENDPOINTS':'172.16.20.49:8108'}
        definition={'success':True,'data':[{'schema':'typesense','name':'fixture','type':'BASE TABLE'}]}
        records=[(2,1,6,'',('172.16.20.49',8108))]
        with patch.dict(os.environ,env),patch('socket.getaddrinfo',return_value=records), \
             patch.object(api,'_principal',return_value=ACTOR),patch.object(api,'_mutating'), \
             patch.object(api,'sql_dataset_context',return_value=None), \
             patch.object(typesense_adapter.TypesenseDestination,'schema',return_value={'fields':[{'name':'label','type':'string'}]}), \
             patch.object(typesense_adapter.TypesenseDestination,'request',return_value=(200,b'{"id":"1","label":"hello"}\n')), \
             patch.object(api,'runtime_call',side_effect=[{'success':True,'version':1},{'success':True}]) as runtime, \
             patch.object(api,'dataset_call',side_effect=[definition,definition]) as datasets, \
             patch.object(api,'_runtime_body',return_value=target):
            result=self.client.post(f'{PATH}/{UUID(int=2)}/direct-datasets/{UUID(int=3)}/preview',json={'page':1})
        self.assertEqual(result.status_code,200)
        self.assertEqual(result.json['data']['rows'],[['1','hello']])
        self.assertEqual(runtime.call_args.args[1],'CHECK_SOURCE')
        self.assertEqual(datasets.call_count,2)

    def test_private_source_permission_is_exact_and_scoped(self):
        policy = {
            "STUDIO_SQL_HOST_POLICY": "dynamic", "STUDIO_SQL_ALLOWED_NETWORKS": "",
            "STUDIO_SQL_ALLOWED_PORTS": "1433", "STUDIO_SQL_ALLOW_PRIVATE": "false",
            "C1_STUDIO_NATIVE_SQL_PRIVATE_IPS": "172.16.20.12",
        }
        target = {**BODY, "connector_type": "sqlserver", "server_host": "172.16.20.12"}
        with (patch.dict(os.environ, policy), patch.object(sqlserver, "_is_local_address", return_value=False),
              patch.object(api, "_principal", return_value=ACTOR), patch.object(api, "_mutating"),
              patch.object(sqlserver, "pyodbc") as driver):
            self.assertEqual(self.client.post(f"{PATH}/test", json=target).status_code, 200)
            for host in ("172.16.20.13", "127.0.0.1", "169.254.169.254"):
                self.assertEqual(self.client.post(f"{PATH}/test", json={**target, "server_host": host}).status_code, 403)
            with self.assertRaisesRegex(ValueError, "SQL_PRIVATE_DESTINATION_DISABLED"):
                sqlserver.validate_sqlserver_host(target["server_host"])
            driver.connect.assert_called_once()

    def test_sql_certificate_exception_requires_exact_encrypted_trial_host(self):
        policy = {
            "STUDIO_SQL_HOST_POLICY": "dynamic", "STUDIO_SQL_ALLOWED_NETWORKS": "",
            "STUDIO_SQL_ALLOWED_PORTS": "1433", "STUDIO_SQL_ALLOW_PRIVATE": "false",
            "STUDIO_ALLOW_UNTRUSTED_CERT": "false",
            "C1_STUDIO_NATIVE_SQL_PRIVATE_IPS": "172.16.20.12,172.16.20.13",
            "C1_STUDIO_NATIVE_SQL_TRUST_CERT_IPS": "172.16.20.12",
        }
        target = {**BODY, "connector_type": "sqlserver", "server_host": "172.16.20.12",
                  "encrypt_transport": True, "trust_server_certificate": True}
        with (patch.dict(os.environ, policy), patch.object(sqlserver, "_is_local_address", return_value=False),
              patch.object(api, "_principal", return_value=ACTOR), patch.object(api, "_mutating"),
              patch.object(sqlserver.pyodbc, "connect", side_effect=sqlserver.pyodbc.Error(
                  "28000", "Login failed 18456 sample-secret"
              )) as connect):
            rejected = self.client.post(f"{PATH}/test", json={**target, "server_host": "172.16.20.13"})
            unencrypted = self.client.post(f"{PATH}/test", json={**target, "encrypt_transport": False})
            self.assertEqual(rejected.json["code"], "UNTRUSTED_CERT_DISABLED")
            self.assertEqual(unencrypted.json["code"], "UNTRUSTED_CERT_DISABLED")
            response = self.client.post(f"{PATH}/test", json=target)
            self.assertEqual(response.json["code"], "SQL_LOGIN_FAILED")
            self.assertNotIn("sample-secret", response.text)
            self.assertIn("Encrypt=yes;TrustServerCertificate=yes;", connect.call_args.args[0])
            connect.assert_called_once()
            self.assertFalse(sqlserver.trust_server_cert_allowed(target["server_host"], True))

    def test_postgresql_trial_verifies_configured_name_without_changing_target_ip(self):
        policy = {
            "C1_STUDIO_NATIVE_SQL_PRIVATE_IPS": "172.16.20.49",
            "C1_STUDIO_NATIVE_POSTGRES_TLS_ENDPOINT": "172.16.20.49:5432",
            "C1_STUDIO_NATIVE_POSTGRES_TLS_NAME": "fixture-source",
            "C1_STUDIO_NATIVE_POSTGRES_TLS_CA": "/tmp/fixture-postgres-ca.crt",
            "STUDIO_POSTGRESQL_ALLOWED_PORTS": "5432,5434",
            "STUDIO_SQL_HOST_POLICY": "dynamic", "STUDIO_SQL_ALLOWED_NETWORKS": "",
            "STUDIO_SQL_ALLOW_PRIVATE": "false",
        }
        body = {**BODY, "server_host": "172.16.20.49", "encrypt_transport": True}
        with (patch.dict(os.environ, policy), patch.object(sqlserver, "_is_local_address", return_value=False),
              patch("psycopg.connect") as connect, api._source_policy()):
            postgresql_adapter._connect(postgresql_adapter.make_target(body))
            options = connect.call_args.kwargs
            self.assertEqual(options["hostaddr"], "172.16.20.49")
            self.assertEqual(options["host"], "fixture-source")
            self.assertEqual(options["sslmode"], "verify-full")
            self.assertEqual(options["sslrootcert"], "/tmp/fixture-postgres-ca.crt")

            postgresql_adapter._connect(postgresql_adapter.make_target({**body, "server_port": 5434}))
            self.assertEqual(connect.call_args.kwargs["host"], "172.16.20.49")
            self.assertEqual(connect.call_args.kwargs["sslrootcert"], "system")

            postgresql_adapter._connect(postgresql_adapter.make_target({**body, "encrypt_transport": False}))
            self.assertEqual(connect.call_args.kwargs["sslmode"], "disable")

    def test_postgresql_test_returns_specific_codes_without_raw_driver_errors(self):
        import psycopg

        examples = (
            ('FATAL: password authentication failed for user "fixture-secret"', "POSTGRESQL_LOGIN_REJECTED"),
            ("SSL error: certificate verify failed", "POSTGRESQL_TLS_FAILED"),
            ("FATAL: no pg_hba.conf entry for host", "POSTGRESQL_CLIENT_NOT_ALLOWED"),
            ('FATAL: database "fixture" does not exist', "POSTGRESQL_DATABASE_UNAVAILABLE"),
        )
        policy = {"C1_STUDIO_NATIVE_SQL_PRIVATE_IPS": "172.16.20.49", "STUDIO_SQL_HOST_POLICY": "dynamic",
                  "STUDIO_SQL_ALLOWED_NETWORKS": "", "STUDIO_POSTGRESQL_ALLOWED_PORTS": "5432"}
        with (patch.object(api, "_principal", return_value=ACTOR), patch.object(api, "_mutating"),
              patch.dict(os.environ, policy), patch.object(sqlserver, "_is_local_address", return_value=False),
              patch.object(postgresql_adapter, "_connect") as connect):
            for detail, expected in examples:
                with self.subTest(expected=expected):
                    connect.side_effect = psycopg.OperationalError(detail)
                    response = self.client.post(f"{PATH}/test", json={**BODY, "server_host": "172.16.20.49"})
                    self.assertEqual(response.status_code, 400)
                    self.assertEqual(response.get_json()["code"], expected)
                    self.assertNotIn(detail, response.text)
                    self.assertNotIn("fixture-secret", response.text)

    def test_write_requires_csrf(self):
        with patch.object(api, "_principal", return_value=ACTOR), patch.object(api, "_test") as test:
            self.assertEqual(self.client.post(PATH, json=BODY).status_code, 403)
            test.assert_not_called()

    def test_saves_encrypted_and_never_returns_secret(self):
        key = b"x" * 32
        with (patch.object(api, "_principal", return_value=ACTOR),
              patch.object(api, "_mutating"), patch.object(api, "resolve"),
              patch.object(api, "_test") as source_login, patch.object(api, "_vault_key", return_value=key),
              patch.object(api, "call", return_value={"success": True}) as database):
            result = self.client.post(PATH, json=BODY)
        source_login.assert_not_called()
        self.assertEqual(result.status_code, 201)
        actor, action, connection = database.call_args.args
        fields = database.call_args.kwargs["fields"]
        self.assertEqual((actor, action), (ACTOR, "CREATE"))
        self.assertNotIn("password", fields)
        self.assertNotIn(BODY["password"], result.text)
        self.assertEqual(AESGCM(key).decrypt(
            bytes.fromhex(fields["nonce_hex"]), bytes.fromhex(fields["ciphertext_hex"]),
            f"coreanalytics-studio-native-connections-v2:{connection}".encode(),
        ).decode(), BODY["password"])

    def test_edit_can_keep_existing_credentials_without_source_login(self):
        check = {"success": True, "connector_type": "postgresql", "version": 1}
        with (patch.object(api, "_principal", return_value=ACTOR), patch.object(api, "_mutating"),
              patch.object(api, "resolve") as connector, patch.object(api, "_test") as source_login,
              patch.object(api, "_vault_key") as vault_key,
              patch.object(api, "call", side_effect=[check, {"success": True}]) as database):
            response = self.client.patch(f"{PATH}/{UUID(int=2)}", json={**BODY, "password": ""})
        self.assertEqual(response.status_code, 200)
        self.assertEqual(connector.return_value.validate_target.call_args.args[0].password, "UNCHANGED_SECRET")
        source_login.assert_not_called()
        vault_key.assert_not_called()
        self.assertNotIn("password", database.call_args.kwargs["fields"])
        self.assertNotIn("ciphertext_hex", database.call_args.kwargs["fields"])

    def test_source_failure_never_persists(self):
        with (patch.object(api, "_principal", return_value=ACTOR), patch.object(api, "_mutating"),
              patch.object(api, "_test", return_value=False), patch.object(api, "call") as database):
            self.assertEqual(self.client.post(f"{PATH}/test", json=BODY).status_code, 400)
            database.assert_not_called()

    def test_cross_user_edit_cannot_test_source(self):
        with (patch.object(api, "_principal", return_value=ACTOR), patch.object(api, "_mutating"),
              patch.object(api, "_test") as test,
              patch.object(api, "call", return_value={"success": False, "code": "NATIVE_CONNECTION_ACCESS_DENIED"})):
            self.assertEqual(self.client.patch(f"{PATH}/{UUID(int=2)}", json=BODY).status_code, 403)
            test.assert_not_called()


class NativeConnectionRuntimeTests(unittest.TestCase):
    def setUp(self):
        self.connection_id = UUID(int=20)
        self.url = f"{PATH}/{self.connection_id}"
        app = Flask(__name__)
        app.register_blueprint(api.native_connections_bp)
        self.client = app.test_client()
        for patcher in (
            patch.dict(os.environ, {"C1_STUDIO_NATIVE_CONNECTIONS_ENABLED": "YES_LOCAL_ONLY"}),
            patch.object(api, "_principal", return_value=ACTOR),
            patch.object(api, "_mutating"),
        ):
            patcher.start()
            self.addCleanup(patcher.stop)

    def test_activation_opens_and_tests_existing_encrypted_credential(self):
        key = b"x" * 32
        nonce = b"a" * 12
        target = {k: v for k, v in BODY.items() if k != "password"}
        record = {
            "success": True, "target": target, "version": 7, "nonce_hex": nonce.hex(),
            "ciphertext_hex": AESGCM(key).encrypt(
                nonce, BODY["password"].encode(), api._credential_context(self.connection_id)
            ).hex(),
        }
        with (patch.object(api, "_vault_key", return_value=key),
              patch.object(api, "_test", return_value=True) as test,
              patch.object(api, "runtime_call", side_effect=[record, {"success": True, "is_active": True}]) as gateway):
            response = self.client.patch(f"{self.url}/active", json={"is_active": True})
        self.assertEqual(response.json, {"success": True, "is_active": True})
        self.assertEqual(test.call_args.args[0], BODY)
        self.assertEqual(gateway.call_args_list[1].args, (ACTOR, "ACTIVATE", self.connection_id, 7))
        self.assertNotIn(BODY["password"], response.text)

    def test_failed_activation_leaves_status_unchanged(self):
        with (patch.object(api, "_runtime_body", return_value=BODY),
              patch.object(api, "_test", return_value=False),
              patch.object(api, "runtime_call", return_value={"success": True, "version": 2}) as gateway):
            response = self.client.patch(f"{self.url}/active", json={"is_active": True})
        self.assertEqual(response.json["code"], "NATIVE_CONNECTION_TEST_FAILED")
        gateway.assert_called_once_with(ACTOR, "ACTIVATION_TARGET", self.connection_id)

    def test_preview_has_no_sql_input_and_rechecks_before_returning_data(self):
        source = {"schema": "public", "name": "source", "type": "BASE TABLE", "page": 1}
        with patch.object(api, "runtime_call") as gateway:
            response = self.client.post(f"{self.url}/source-preview", json={**source, "sql": "SELECT 1"})
            self.assertEqual(response.status_code, 400)
            gateway.assert_not_called()
        with (patch.object(api, "_runtime_body", return_value=BODY),
              patch.object(api, "_target"),
              patch.object(api, "resolve") as connector,
              patch.object(api, "runtime_call", side_effect=[
                  {"success": True, "version": 3},
                  {"success": False, "code": "NATIVE_CONNECTION_CHANGED"},
              ]) as gateway):
            connector.return_value.preview.return_value = {"rows": [["stale-private-row"]]}
            response = self.client.post(f"{self.url}/source-preview", json=source)
        self.assertEqual(response.status_code, 409)
        self.assertNotIn("stale-private-row", response.text)
        self.assertEqual(gateway.call_args.args, (ACTOR, "CHECK_SOURCE", self.connection_id, 3))

    def test_direct_save_only_persists_a_verified_source_reference(self):
        source = {"schema": "public", "name": "source", "type": "BASE TABLE"}
        with (patch.object(api, "_runtime_body", return_value=BODY),
              patch.object(api, "_target"), patch.object(api, "resolve") as connector,
              patch.object(api, "runtime_call", return_value={"success": True, "version": 8}),
              patch.object(api, "dataset_call", return_value={"success": True}) as dataset):
            connector.return_value.object_exists.return_value = False
            self.assertEqual(self.client.post(f"{self.url}/direct-datasets",
                json={"dataset_name": "Example", "source": source}).status_code, 400)
            dataset.assert_not_called()
            connector.return_value.object_exists.return_value = True
            self.assertEqual(self.client.post(f"{self.url}/direct-datasets",
                json={"dataset_name": "Example", "source": source}).status_code, 201)
        self.assertEqual(dataset.call_args.kwargs["fields"], {
            "dataset_name": "Example", "source_schema": "public", "source_name": "source",
            "source_type": "BASE TABLE", "connection_version": 8,
        })

    def test_saved_dataset_preview_rechecks_ownership_after_read(self):
        dataset_id = UUID(int=21)
        context = {"connection_id": str(UUID(int=2)), "token": "fixture",
                   "source": {"schema": "public", "name": "source", "type": "BASE TABLE"},
                   "restriction": {"protected": True, "column": "category", "values": ["public"]}}
        with (patch.object(api, "_runtime_body", return_value=BODY),
              patch.object(api, "_target"), patch.object(api, "resolve") as connector,
              patch.object(api, "sql_dataset_context", return_value=context),
              patch.object(api, "recheck_sql_dataset", side_effect=PermissionError)):
            connector.return_value.preview.return_value = {"rows": [["private-row"]]}
            response = self.client.post(f"{self.url}/direct-datasets/{dataset_id}/preview", json={"page": 1})
        self.assertEqual(response.status_code, 403)
        self.assertNotIn("private-row", response.text)
        self.assertEqual(connector.return_value.preview.call_args.kwargs["row_access"].allowed_values, ("public",))
