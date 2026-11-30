"""Dedicated MAIN Identity local runtime. Created by guarded main launcher."""
import os
from flask import request, jsonify
assert os.getenv('CORE_IDENTITY_PASSWORD_PROVIDER') == 'postgres'
assert os.getenv('CORE_IDENTITY_PG_HOST') == '127.0.0.1'
assert os.getenv('CORE_IDENTITY_PG_DATABASE') == 'coreanalytics'
assert os.getenv('CORE_IDENTITY_PG_USER') == 'coreanalytics_app'
assert os.getenv('CORE_IDENTITY_PG_ENABLE_WRITES') == 'YES_LOCAL_ONLY'
from server import app
from app.services.identity_provider import pg_password_enabled
assert pg_password_enabled()
@app.before_request
def _c1_main_write_fence():
    # BEAM/Data Studio writes and all management changes remain DISABLED.
    # This deliberately permits only password login and session logout writes
    # to ca_identity on the MAIN database, with normal guards still mandatory.
    if request.method in ('GET', 'HEAD', 'OPTIONS'):
        return None
    if request.path.rstrip('/') in ('/api/auth/login', '/api/auth/logout'):
        return None
    return jsonify({'success': False, 'code': 'C1_MAIN_LOCAL_WRITE_FENCE',
        'message': 'Only local password login/logout is enabled for MAIN Identity.'}), 423
import json
from pathlib import Path
print('PASS_C1_MAIN_SERVER_IMPORT', flush=True)
print('REGISTERED_ROUTES', len(list(app.url_map.iter_rules())), flush=True)
print('MAIN_DB_ONLY_IDENTITY_LOCAL_LOGIN_LOGOUT; OTHER_WRITES_BLOCKED', flush=True)
app.run(host='127.0.0.1', port=5011, debug=False, use_reloader=False)
