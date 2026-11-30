#!/usr/bin/env python3
"""E6-E4D3C isolated Flask tests; no DB and no persistent writes."""
import os
import uuid
from unittest.mock import patch
from flask import Flask
from app.routes.studio_connections_pg_write_contract import studio_connections_pg_write_contract_bp

ACTOR = '11111111-1111-4111-8111-111111111111'
OTHER = '22222222-2222-4222-8222-222222222222'
CONN = str(uuid.UUID('33333333-3333-4333-8333-333333333333'))
BASE = '/api/studio/connections-pg-write-contract'
ENV = {'E6E4D3C_WRITE_CONTRACT_ENABLED':'YES_LOCAL_ONLY',
       'STUDIO_OBJECT_ACCESS_PG_READ_ENABLED':'YES_LOCAL_ONLY',
       'CORE_IDENTITY_PG_DATABASE':'coreanalytics_c1_test',
       'CORE_IDENTITY_PG_HOST':'127.0.0.1', 'CORE_IDENTITY_PG_PORT':'5433',
       'CORE_IDENTITY_PG_USER':'coreanalytics_app'}
app = Flask(__name__)
app.register_blueprint(studio_connections_pg_write_contract_bp)
client = app.test_client()

with patch.dict(os.environ, {**ENV,'E6E4D3C_WRITE_CONTRACT_ENABLED':''}):
    with patch('app.routes.studio_connections_pg_write_contract._principal', side_effect=AssertionError('no principal when disabled')):
        r = client.post(BASE, json={'connection_name':'x'})
        assert r.status_code == 503 and r.json['code']=='PG_NATIVE_WRITE_DISABLED'
print('PASS: write contract disabled by default')

with patch.dict(os.environ, ENV):
    with patch('app.routes.studio_connections_pg_write_contract._principal', side_effect=PermissionError('AUTH_REQUIRED')):
        assert client.post(BASE,json={'connection_name':'x'}).status_code == 401
    with patch('app.routes.studio_connections_pg_write_contract._principal', side_effect=PermissionError('DATA_STUDIO_FORBIDDEN')):
        assert client.post(BASE,json={'connection_name':'x'}).status_code == 403
    with patch('app.routes.studio_connections_pg_write_contract._principal', return_value=ACTOR), \
         patch('app.routes.studio_connections_pg_write_contract.valid_csrf',return_value=False):
        assert client.post(BASE,json={'connection_name':'x'}).json['code']=='CSRF_ORIGIN_REJECTED'
print('PASS: session, Data Studio permission and CSRF enforced')

with patch.dict(os.environ, ENV):
    with patch('app.routes.studio_connections_pg_write_contract._principal', return_value=ACTOR), \
         patch('app.routes.studio_connections_pg_write_contract.valid_csrf',return_value=True), \
         patch('app.routes.studio_connections_pg_write_contract.read_object_access',return_value={'effective_role':'OWNER'}) as reader:
        r = client.patch(BASE+'/'+CONN+'?actor_user_id='+OTHER,
                         headers={'X-Actor-User-ID': OTHER},
                         json={'connection_name':'safe'})
        assert (r.status_code, r.json['code']) == (503, 'PG_NATIVE_WRITE_EXECUTOR_NOT_PROVISIONED')
        reader.assert_called_once_with(ACTOR,'CHECK','CONNECTION',CONN)
        assert r.headers['Cache-Control']=='no-store'
        assert 'safe' not in r.get_data(as_text=True)
        assert client.post(BASE,json={'connection_name':'new'}).status_code==503
        assert client.post(BASE+'/'+CONN+'/rekey',json={'password':'SYNTHETIC_DO_NOT_USE'}).status_code==503
        assert client.patch(BASE+'/'+CONN+'/deactivate',json={}).status_code==503
        assert client.post(BASE+'/'+CONN+'/rekey',json={'password':'secret','actor_user_id':OTHER}).status_code==400
        assert client.post(BASE+'/'+CONN+'/rekey',json={'password':'secret'}).headers['Cache-Control']=='no-store'
        assert 'SYNTHETIC_DO_NOT_USE' not in r.get_data(as_text=True)
print('PASS: actor spoofing ignored; owner checked, no write executor; secrets not echoed')

with patch.dict(os.environ, ENV):
    with patch('app.routes.studio_connections_pg_write_contract._principal', return_value=ACTOR), \
         patch('app.routes.studio_connections_pg_write_contract.valid_csrf',return_value=True), \
         patch('app.routes.studio_connections_pg_write_contract.read_object_access',return_value={'effective_role':'ADMIN'}):
        r=client.patch(BASE+'/'+CONN,json={'connection_name':'x'})
        assert (r.status_code,r.json['code']) == (403,'OWNER_REQUIRED')
    with patch('app.routes.studio_connections_pg_write_contract._principal', return_value=ACTOR), \
         patch('app.routes.studio_connections_pg_write_contract.valid_csrf',return_value=True), \
         patch('app.routes.studio_connections_pg_write_contract.read_object_access',return_value={'effective_role':'EDITOR'}):
        assert client.patch(BASE+'/'+CONN,json={'connection_name':'x'}).status_code==403
print('PASS: admin/editor cannot modify owner-only connection')
print('RESULT: E6-E4D3C ISOLATED HTTP WRITE AUTH CONTRACT PASS (MOCKED; NO DATABASE WRITES)')
