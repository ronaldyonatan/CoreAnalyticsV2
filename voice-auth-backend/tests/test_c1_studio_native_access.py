import hashlib
import hmac
import uuid
import unittest
from unittest.mock import patch

from flask import Flask

from app.routes import c1_studio_native_access_api as access

ACTOR = str(uuid.UUID(int=1))
OBJECT = str(uuid.UUID(int=2))
TARGET = str(uuid.UUID(int=3))
URL = f"/api/studio/native-preview/access/CHART/{OBJECT}"
COMMAND = {"action": "SHARE", "principal_type": "USER", "principal_id": TARGET, "access_role": "VIEWER"}


def client():
    app = Flask(__name__)
    app.register_blueprint(access.native_access_bp)
    return app.test_client()



class NativeAccessTests(unittest.TestCase):
    def setUp(self):
        env = patch.dict("os.environ", {"C1_STUDIO_NATIVE_ACCESS_ENABLED": "YES_LOCAL_ONLY"})
        env.start()
        self.addCleanup(env.stop)

    @patch.dict("os.environ", {"C1_STUDIO_NATIVE_ACCESS_ENABLED": ""})
    def test_disabled_by_default(self):
        self.assertEqual(client().post(URL, json=COMMAND).status_code, 503)

    def test_session_and_csrf_required(self):
        with patch.object(access, "_principal", return_value=(None, 401)):
            self.assertEqual(client().post(URL, json=COMMAND).status_code, 401)
        with patch.object(access, "_principal", return_value=(ACTOR, 200)):
            self.assertEqual(client().post(URL, json=COMMAND).status_code, 403)

    @patch.object(access, "_principal", return_value=(ACTOR, 200))
    @patch.object(access, "valid_csrf", return_value=True)
    def test_client_cannot_supply_actor(self, csrf, principal):
        self.assertEqual(client().post(URL, json={**COMMAND, "actor": TARGET}).status_code, 400)

    @patch.object(access, "_principal", return_value=(ACTOR, 200))
    @patch.object(access, "valid_csrf", return_value=True)
    @patch.object(access, "_key", return_value=b"x" * 32)
    def test_database_receives_signed_actor_target_and_payload(self, key, csrf, principal):
        with patch.object(access, "identity_connect") as connect:
            connection = connect.return_value.__enter__.return_value
            connection.execute.return_value.fetchone.return_value = (False,)
            self.assertEqual(client().post(URL, json=COMMAND).status_code, 403)
        self.assertEqual(connection.execute.call_args_list[0].args, ("SET TRANSACTION READ WRITE",))
        _, params = connection.execute.call_args.args
        actor, kind, obj, epoch, nonce, payload, signature = params
        self.assertEqual((actor, kind, str(obj)), (ACTOR, "CHART", OBJECT))
        message = f"studio-access-v1|{actor}|{kind}|{obj}|{epoch}|{nonce}|{payload}"
        self.assertTrue(hmac.compare_digest(signature, hmac.new(b"x" * 32, message.encode(), hashlib.sha256).hexdigest()))


class NativePreviewIdentityTests(unittest.TestCase):
    def test_postgres_session_uses_postgres_access_profile(self):
        from app.routes import c1_studio_native_preview_api as preview

        app = Flask(__name__)
        app.register_blueprint(preview.c1_studio_native_preview_bp)
        with app.test_request_context("/api/studio/native-preview/catalog/CONNECTION", headers={"Cookie": "core_session=pg.fixture"}), \
             patch.object(preview, "current_session", return_value={"user_id": ACTOR}), \
             patch.object(preview, "get_user_access_profile", return_value={"menus": [{"route_key": "data_studio"}]}) as profile:
            self.assertEqual(preview._principal(), (ACTOR, 200))
            profile.assert_called_once_with(ACTOR, backend=preview.identity_pg)

    def test_legacy_session_uses_existing_access_profile(self):
        from app.routes import c1_studio_native_preview_api as preview

        app = Flask(__name__)
        with app.test_request_context(headers={"Cookie": "core_session=fixture"}), \
             patch.object(preview, "current_session", return_value={"user_id": ACTOR}), \
             patch.object(preview, "get_user_access_profile", return_value={"menus": [{"route_key": "data_studio"}]}) as profile:
            self.assertEqual(preview._principal(), (ACTOR, 200))
            profile.assert_called_once_with(ACTOR)
