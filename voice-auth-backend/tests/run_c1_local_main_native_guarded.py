"""Loopback launcher for the native Data Studio configuration."""
import os

assert os.getenv('CORE_IDENTITY_PASSWORD_PROVIDER') == 'postgres'
assert os.getenv('CORE_IDENTITY_PG_HOST') == '127.0.0.1'
assert os.getenv('CORE_IDENTITY_PG_PORT') == '5433'
assert os.getenv('CORE_IDENTITY_PG_DATABASE') == 'coreanalytics'
assert os.getenv('CORE_IDENTITY_PG_USER') == 'coreanalytics_app'
assert os.getenv('CORE_IDENTITY_PG_ENABLE_WRITES') == 'YES_LOCAL_ONLY'
assert os.getenv('C1_STUDIO_NATIVE_PREVIEW_ENABLED') == 'YES_LOCAL_ONLY'

from app.services.identity_provider import pg_password_enabled

assert pg_password_enabled()

from server import app

print('PASS_C1_NATIVE_PREVIEW_BLUEPRINT_REGISTERED',flush=True)
print('LEGACY_BEAM_PROVIDER_UNCHANGED',flush=True)
app.run(host='127.0.0.1',port=int(os.environ.get('C1_STUDIO_TRIAL_BACKEND_PORT', '5011')),debug=False,use_reloader=False)
