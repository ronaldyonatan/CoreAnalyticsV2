#!/usr/bin/env python3
"""No database or server change. Isolated Flask test client, mocked source dependencies."""
from __future__ import annotations
import os
from unittest.mock import patch
from flask import Flask
from app.routes.studio_connections_pg_http_preview import studio_connections_pg_preview_bp

ACTOR = '3a3a3a3a-3a3a-4a3a-8a3a-3a3a3a3a3a3a'
ATTACKER = '9b9b9b9b-9b9b-4b9b-8b9b-9b9b9b9b9b9b'
SNAPSHOT = 'a31ffcd2-f27d-4b71-9c1d-e982c26aaced'
BASE = '/api/studio/connections-pg-preview'
app = Flask('e6e4d1_contract')
app.register_blueprint(studio_connections_pg_preview_bp)
client = app.test_client()

with patch.dict(os.environ, {'E6E4D1_HTTP_PREVIEW_ENABLED': '',
                            'STUDIO_CONNECTIONS_PG_PREVIEW_ENABLED':'YES_LOCAL_ONLY',
                            'CORE_IDENTITY_PG_DATABASE':'coreanalytics_c1_test',
                            'CORE_IDENTITY_PG_HOST':'localhost',
                            'CORE_IDENTITY_PG_PORT':'5433',
                            'CORE_IDENTITY_PG_USER':'coreanalytics_app',
                            'E6E4D1_SNAPSHOT_ID': SNAPSHOT}, clear=False):
    with patch('app.routes.studio_connections_api.current_session', side_effect=AssertionError('session must not be consulted')):
        r = client.get(BASE)
        assert r.status_code == 503 and r.json['code'] == 'PG_HTTP_PREVIEW_DISABLED'
print('PASS: default-disabled gate')

env = {'E6E4D1_HTTP_PREVIEW_ENABLED':'YES_LOCAL_ONLY',
       'STUDIO_CONNECTIONS_PG_PREVIEW_ENABLED':'YES_LOCAL_ONLY',
       'CORE_IDENTITY_PG_DATABASE':'coreanalytics_c1_test',
       'CORE_IDENTITY_PG_HOST':'127.0.0.1',
       'CORE_IDENTITY_PG_PORT':'5433',
       'CORE_IDENTITY_PG_USER':'coreanalytics_app',
       'E6E4D1_SNAPSHOT_ID': SNAPSHOT}
with patch.dict(os.environ, env, clear=False):
    with patch('app.routes.studio_connections_api.current_session', return_value=None):
        r = client.get(BASE)
        assert r.status_code == 401 and r.json['code'] == 'AUTH_REQUIRED'
    with patch('app.routes.studio_connections_api.current_session', return_value={'user_id': ACTOR}), \
         patch('app.routes.studio_connections_api.get_user_access_profile', return_value={'menus':[]}):
        r = client.get(BASE)
        assert r.status_code == 403 and r.json['code'] == 'DATA_STUDIO_FORBIDDEN'
print('PASS: missing/unauthorized session rejected')

with patch.dict(os.environ, env, clear=False):
    with patch('app.routes.studio_connections_api.current_session', return_value={'user_id': ACTOR}), \
         patch('app.routes.studio_connections_api.get_user_access_profile', return_value={'menus':[{'route_key':'data_studio'}]}), \
         patch('app.routes.studio_connections_pg_http_preview.list_connections_preview', return_value=[{'connection_id':SNAPSHOT,'credential_state':'REKEY_REQUIRED','is_active':False}]) as reader:
        r = client.get(BASE+'?actor_user_id='+ATTACKER, headers={'X-Actor-User-ID':ATTACKER})
        assert r.status_code == 200 and r.json['success'] is True
        reader.assert_called_once_with(ACTOR, SNAPSHOT)
        assert r.headers['Cache-Control']=='no-store'
        for method in ('post','put','patch','delete'):
            assert getattr(client,method)(BASE,json={'actor_user_id':ATTACKER}).status_code == 405
print('PASS: actor spoofing ignored; GET only; cache disabled')

with patch.dict(os.environ, {**env,'CORE_IDENTITY_PG_DATABASE':'coreanalytics'}, clear=False):
    assert client.get(BASE).status_code == 503
print('PASS: production DB explicitly forbidden')
print('RESULT: E6-E4D1 ISOLATED FLASK SECURITY CONTRACT PASS (MOCKED, NOT LIVE HTTP/DB)')
