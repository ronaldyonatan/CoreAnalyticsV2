import os
import sys
import types
import getpass
import psycopg
from flask import Flask

# PostgreSQL Clean Staging only
os.environ.update({
    "CORE_IDENTITY_PASSWORD_PROVIDER": "postgres",
    "CORE_IDENTITY_PG_ENABLE_WRITES": "YES_LOCAL_ONLY",
    "CORE_IDENTITY_PG_HOST": "127.0.0.1",
    "CORE_IDENTITY_PG_PORT": "5433",
    "CORE_IDENTITY_PG_DATABASE": "coreanalytics_c1_migration_test",
    "CORE_IDENTITY_PG_USER": "coreanalytics_app",
    "CORE_C1_GROUP_CANDIDATE": "YES_LOCAL_TEST_ONLY",
    "CORE_C1_GROUP_PG_DATABASE": "coreanalytics_c1_migration_test",
})

os.environ["CORE_IDENTITY_PG_PASSWORD"] = getpass.getpass(
    "Password PostgreSQL coreanalytics_app: "
)

with psycopg.connect(
    host="127.0.0.1",
    port=5433,
    dbname="coreanalytics_c1_migration_test",
    user="coreanalytics_app",
    password=os.environ["CORE_IDENTITY_PG_PASSWORD"],
    connect_timeout=5,
) as conn:
    with conn.cursor() as cur:
        cur.execute("SELECT current_database(), current_user")
        assert cur.fetchone() == (
            "coreanalytics_c1_migration_test",
            "coreanalytics_app",
        )

print("PASS_C1_APPLICATION_CONNECTION")

# Disable SpeechBrain import only in this local test process.
speechbrain = types.ModuleType("speechbrain")
speechbrain.__path__ = []

inference = types.ModuleType("speechbrain.inference")
inference.__path__ = []

speaker = types.ModuleType("speechbrain.inference.speaker")

class SpeakerRecognition:
    @classmethod
    def from_hparams(cls, *args, **kwargs):
        raise RuntimeError("VOICE_DISABLED_C1_LOCAL_TRIAL")

speaker.SpeakerRecognition = SpeakerRecognition

sys.modules["speechbrain"] = speechbrain
sys.modules["speechbrain.inference"] = inference
sys.modules["speechbrain.inference.speaker"] = speaker

# Only load Authentication and Management.
from app.services.auth_api import auth_bp
from app.routes.management_api import management_bp

app = Flask("coreanalytics_c1_frontend_trial")
app.config["SECRET_KEY"] = os.urandom(32)

app.register_blueprint(auth_bp)
app.register_blueprint(management_bp)

print("PASS_C1_MINIMAL_FLASK_IMPORT")
print("C1 Native Authentication: 127.0.0.1:5011")
print("Voice disabled; Data Studio routes not loaded")

app.run(
    host="127.0.0.1",
    port=5011,
    debug=False,
    use_reloader=False,
)
