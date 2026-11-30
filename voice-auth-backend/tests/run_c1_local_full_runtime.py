"""C1 one-pass local full Flask runner. Never run in production."""
import os
from flask import request, jsonify

assert os.environ.get('CORE_IDENTITY_PASSWORD_PROVIDER') == 'postgres'
assert os.environ.get('CORE_IDENTITY_PG_HOST') == '127.0.0.1'
assert os.environ.get('CORE_IDENTITY_PG_DATABASE') == 'coreanalytics_c1_migration_test'
assert os.environ.get('CORE_IDENTITY_PG_USER') == 'coreanalytics_app'
assert os.environ.get('CORE_IDENTITY_PG_ENABLE_WRITES') == 'YES_LOCAL_ONLY'

from server import app
from app.services.identity_provider import pg_password_enabled
assert pg_password_enabled(), 'Postgres provider changed during server imports'
assert os.environ.get('CORE_IDENTITY_PG_DATABASE') == 'coreanalytics_c1_migration_test'

# Local-only safety fence: authentication remains real; non-identity writes are
# deliberately disabled until the downstream Data Studio storage is proven safe.
@app.before_request
def _c1_external_write_fence():
    if request.method in ('GET', 'HEAD', 'OPTIONS'):
        return None
    route = request.path.rstrip('/')
    if route.startswith('/api/auth/') or route.startswith('/api/management/'):
        return None  # Underlying authorization/CSRF/PG guards remain mandatory.
    return jsonify({'success': False, 'code': 'C1_LOCAL_STUDIO_WRITE_BLOCKED',
                    'message': 'Local trial: non-identity writes blocked until datastore isolation verified.'}), 423

print('PASS_C1_FULL_SERVER_IMPORT', flush=True)
print('REGISTERED_ROUTES', len(list(app.url_map.iter_rules())), flush=True)
import json
from pathlib import Path
route_file = Path('c1_private_review/local_full_trial/registered_routes.json')
route_file.parent.mkdir(parents=True, exist_ok=True)
route_file.write_text(json.dumps([{'rule': r.rule, 'methods': sorted(r.methods - {'HEAD', 'OPTIONS'})} for r in app.url_map.iter_rules()], indent=2))
print('LOCAL_STUDIO_WRITE_FENCE_ACTIVE', flush=True)
app.run(host='127.0.0.1', port=5011, debug=False, use_reloader=False)
