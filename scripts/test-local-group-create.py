"""Exercise the release API on a private Docker network with disposable PostgreSQL."""
from pathlib import Path
import runpy
import subprocess
import sys
import tempfile

root = Path(__file__).resolve().parents[1]
pg = runpy.run_path(str(root / 'scripts/test-local-pg-pool.py'))
run, sql, network = pg['run'], pg['sql'], pg['NAME']
pg['ENV']['CORE_IDENTITY_PG_PASSWORD'] = pg['ENV']['PGPASSWORD']

schema = """
CREATE SCHEMA ca_identity;
SET search_path = ca_identity;
CREATE TABLE user_account(user_id uuid PRIMARY KEY, username text, display_name text, email text,
    is_active boolean DEFAULT true, is_locked boolean DEFAULT false);
CREATE TABLE user_session(session_id uuid PRIMARY KEY, user_id uuid, session_token_hash text,
    auth_method text DEFAULT 'PASSWORD', revoked_at timestamp, expires_at timestamp);
CREATE TABLE user_group(group_id uuid PRIMARY KEY DEFAULT gen_random_uuid(), group_name varchar(100),
    group_code varchar(50) NOT NULL, description varchar(500), is_active boolean DEFAULT true,
    created_by varchar(100), created_at timestamp DEFAULT now(), updated_at timestamp);
CREATE UNIQUE INDEX uq_core_group_code_ci ON user_group(lower(group_code));
CREATE TABLE menu(menu_id uuid PRIMARY KEY, menu_code text, menu_name text, is_active boolean,
    parent_menu_id uuid, route_key text, icon_key text, sort_order int);
CREATE TABLE user_group_member(user_id uuid, group_id uuid);
CREATE TABLE group_menu_access(group_id uuid, menu_id uuid, can_view boolean, can_edit boolean,
    can_create boolean DEFAULT false,can_delete boolean DEFAULT false,created_by text,
    updated_at timestamp,updated_by text,PRIMARY KEY(group_id,menu_id));
CREATE UNIQUE INDEX uq_menu ON menu(lower(menu_code));
CREATE SCHEMA ca_ea;
CREATE TABLE ca_ea.workspace_member(user_id uuid PRIMARY KEY,can_edit boolean);
GRANT USAGE ON SCHEMA ca_ea TO coreanalytics_app;
GRANT SELECT ON ca_ea.workspace_member TO coreanalytics_app;
CREATE TABLE activity_event(user_id uuid, session_id uuid, activity_type text, module text,
    action text, http_method text, metadata text);
GRANT USAGE ON SCHEMA ca_identity TO coreanalytics_app;
GRANT SELECT ON ALL TABLES IN SCHEMA ca_identity TO coreanalytics_app;
INSERT INTO menu(menu_id, menu_code, is_active) VALUES(gen_random_uuid(), 'GROUP_MANAGEMENT', true);
INSERT INTO user_account(user_id, username) SELECT gen_random_uuid(), unnest(ARRAY['editor','viewer','expired']);
INSERT INTO user_session(session_id,user_id,session_token_hash,expires_at)
 SELECT gen_random_uuid(),user_id,encode(sha256(convert_to(username,'UTF8')),'hex'),
        (now() AT TIME ZONE 'Asia/Jakarta') + CASE WHEN username='expired' THEN interval '-1 day'
                                                   ELSE interval '1 day' END FROM user_account;
INSERT INTO user_group(group_code,group_name) SELECT username,username FROM user_account;
INSERT INTO user_group_member SELECT user_id,group_id FROM user_account JOIN user_group ON username=group_code;
INSERT INTO group_menu_access(group_id,menu_id,can_view,can_edit) SELECT group_id,menu_id,true,group_code='editor' FROM user_group CROSS JOIN menu;
UPDATE menu SET menu_name='Group Management',route_key='group_management';
INSERT INTO menu(menu_id,menu_code,menu_name,route_key,is_active)
 SELECT gen_random_uuid(),upper(route),route,route,true FROM unnest(ARRAY['user_management','dashboard_designer',
   'company_performance','daily_tracking','revenue_composition','iol_usage','executive_briefing']) AS route;
INSERT INTO menu(menu_id,menu_code,menu_name,is_active) VALUES(gen_random_uuid(),'DATA_STUDIO','Data Studio',true);
INSERT INTO menu(menu_id,menu_code,menu_name,route_key,parent_menu_id,is_active)
 SELECT gen_random_uuid(),'DATA_STUDIO_CONNECTIONS','Connections','data_studio',menu_id,true
 FROM menu WHERE menu_code='DATA_STUDIO';
INSERT INTO group_menu_access(group_id,menu_id,can_view,can_edit)
 SELECT group_id,menu_id,true,false FROM user_group CROSS JOIN menu
 WHERE group_code='editor' AND menu_code IN ('DATA_STUDIO','DATA_STUDIO_CONNECTIONS');
INSERT INTO ca_ea.workspace_member SELECT user_id,true FROM user_account WHERE username='editor';
RESET search_path;
"""

probe = """
from concurrent.futures import ThreadPoolExecutor
from flask import Flask
from app.routes.management_api import management_bp
from app.studio_native_runtime import register_native_studio

app = Flask(__name__)
from app.routes.enterprise_architecture_api import enterprise_architecture_bp
app.register_blueprint(enterprise_architecture_bp)
app.register_blueprint(management_bp)
register_native_studio(app)
url = '/api/management/groups'
payload = dict(group_name='test123', group_code='TEST123', description='')
def request(user='editor', csrf='token', origin='http://localhost', **fields):
    client = app.test_client()
    client.set_cookie('core_session', 'pg.' + user)
    client.set_cookie('core_csrf', 'token')
    result = client.post(url, headers={'Origin':origin, 'X-CSRF-Token':csrf}, json={**payload,**fields})
    return result.status_code, result.json

for expected, opts in [
    (401,dict(user='expired')), (401,dict(user='unknown')), (403,dict(csrf='')),
    (403,dict(origin='https://fixture.invalid')), (403,dict(user='viewer', actor_id='editor')),
    (400,dict(group_code='bad code')), (400,dict(group_name=' ')), (400,dict(group_name='g'*101)),
    (400,dict(description='x'*501)), (400,dict(group_name=['bad'])),
]:
    status, data = request(**opts)
    assert status == expected and not data['success'], (status, data)
with ThreadPoolExecutor(2) as pool:
    results = sorted(pool.map(lambda code:request(group_code=code), ['TEST123','test123']), key=lambda r:r[0])
assert [(status,row['code']) for status,row in results]==[(201,'GROUP_CREATED'),(409,'GROUP_CODE_EXISTS')], results
group = results[0][1]['group']
assert group['group_name']=='test123' and group['group_code']=='TEST123' and group['is_active']
client = app.test_client()
client.set_cookie('core_session','pg.editor')
response = client.get(url+'?search=TEST123')
assert response.status_code == 200, response.json
item, = response.json['items']
assert item['group_id']==group['group_id'] and item['user_count']==item['menu_count']==0
assert client.put(url+'/'+group['group_id'], json={}).status_code == 423
assert client.patch(url+'/'+group['group_id']+'/status', json={}).status_code == 423
print('PASS session, CSRF, permissions, validation, concurrent create 201/409, list and write fence')
client.set_cookie('core_csrf','token')
headers = {'Origin':'http://localhost','X-CSRF-Token':'token'}
groups = {i['group_code']:i['group_id'] for i in client.get(url).json['items']}
def path(group):
    return url+'/'+groups[group]+'/menus'
def menus(group):
    resp=client.get(path(group))
    assert resp.status_code==200,resp.json
    return {item['menu_code']:item for item in resp.json['items']}
def grants(group):
    return {k for k,row in menus(group).items() if row['can_view'] and row['route_key']}
def save(group, keys):
    resp = client.put(path(group),headers=headers,json=dict(menu_ids=[catalog[k]['menu_id'] for k in keys]))
    assert resp.status_code==200,resp.json
    assert grants(group)==set(keys), grants(group)
catalog=menus('TEST123')
all_keys={k for k,row in catalog.items() if row['route_key']}
assert len(all_keys)==21 and not grants('TEST123'), all_keys
assert len([k for k in grants('editor') if k.startswith('DATA_STUDIO_')])==7
assert not any(k.startswith('EA_') for k in grants('viewer'))
save('TEST123',all_keys)
save('TEST123',[])
assert not menus('TEST123')['DATA_STUDIO']['can_view']
assert client.put(path('editor'),headers=headers,json=dict(menu_ids=[])).status_code==403
assert client.get('/api/enterprise-architecture/access').status_code==200
viewer=app.test_client()
viewer.set_cookie('core_session','pg.viewer')
save('viewer',['DATA_STUDIO_DATASETS','EA_KPI'])
assert menus('viewer')['DATA_STUDIO']['can_view']
assert viewer.get('/api/enterprise-architecture/access').status_code==403
from unittest.mock import patch
with patch('app.routes.c1_studio_native_connections_api.call',return_value={'success':True}):
    assert viewer.get('/api/studio/native-connections').status_code==200
    assert viewer.post('/api/studio/native-connections/test',json={}).status_code==403
    assert viewer.get('/api/studio/native-charts').status_code==403
    assert viewer.get('/api/studio/native-designer/dashboards').status_code==403
    save('viewer',['MY_ACCOUNT'])
    assert viewer.get('/api/studio/native-connections').status_code==403
assert not menus('viewer')['DATA_STUDIO']['can_view']
print('PASS 21 menus, legacy grants, grant/clear, parent sync, self-lockout, live revocation and EA membership')
"""

if __name__ == '__main__':
    run('network','create','--internal',network)
    try:
        pg['start']()
        sql(schema)
        sql((root/'voice-auth-backend/migrations/107_c1_native_group_menu_access.sql').read_text())
        installer = root/'scripts/migration-134-windows.py'
        checks = runpy.run_path(str(installer))
        sql(f"""CREATE SCHEMA ca_studio;
            CREATE TABLE ca_studio.native_release_migration(release text PRIMARY KEY, checksum text);
            INSERT INTO ca_studio.native_release_migration VALUES
                ('1.3.4-windows','{checks["checksum"]}'),('1.3.4-oss-candidates','{checks["candidate_checksum"]}');""")
        migration = subprocess.check_output([sys.executable,str(installer),'--groups-only'],text=True)
        assert migration.endswith('COMMIT;\n')
        sql(migration[:-8]+'ROLLBACK;\n')
        assert sql("SELECT to_regprocedure('ca_identity.create_access_group(uuid,text,text,text)') IS NULL;") == 't'
        sql(migration)
        assert 'Migrasi Create Group sudah terpasang' in sql(migration)
        print('PASS patches 124-125 rollback, commit and repeat on 120-123')
        with tempfile.TemporaryDirectory(dir=root) as tmp:
            tls = pg['configure_tls'](tmp)
            print(run('run','--pull=never','--rm','--platform=linux/amd64','--network',network,'-i',*tls,
                '-e','CORE_PG_POOL_SERVICE=voice-auth','-e','CORE_IDENTITY_PG_PASSWORD',
                '-e','CORE_IDENTITY_PG_HOST=postgres-db','-e','CORE_IDENTITY_PG_PORT=5432',
                '-e','CORE_IDENTITY_PG_SSLROOTCERT=/tmp/ca.crt','-e','CORE_API_URL=https://fixture.invalid',
                '-e','BEAM_X_CONNECTION=fixture','-e','BEAM_X_TOKEN=fixture',
                '-e','CORE_IDENTITY_PG_USER=coreanalytics_app','-e','CORE_IDENTITY_PG_DATABASE=coreanalytics',
                '-e','CORE_IDENTITY_PG_MANAGEMENT_READ_PROVIDER=postgres','-e','CORE_IDENTITY_PASSWORD_PROVIDER=postgres',
                '-e','C1_STUDIO_NATIVE_CONNECTIONS_ENABLED=YES_LOCAL_ONLY',
                '-e','C1_STUDIO_NATIVE_CHARTS=YES_LOCAL_ONLY','-e','C1_STUDIO_NATIVE_DASHBOARD_DRAFTS=YES_LOCAL_ONLY',
                '-e','CORE_IDENTITY_PG_ENABLE_WRITES=YES_LOCAL_ONLY','--entrypoint','python',
                'coreanalytics-windows-studio-api:candidate','-',data=probe))
        assert sql("""SELECT count(*) FROM ca_identity.activity_event e
                      JOIN ca_identity.user_account u USING(user_id)
                      JOIN ca_identity.user_group g ON g.group_id::text=e.metadata::jsonb->>'target_group_id'
                      WHERE u.username='editor' AND g.created_by=u.user_id::text AND e.action='CREATE_GROUP'
                        AND g.group_code='TEST123';""") == '1'
        assert sql("SELECT has_table_privilege('coreanalytics_app','ca_identity.user_group','INSERT');") == 'f'
        assert sql("SELECT count(*) FROM ca_identity.group_menu_access a JOIN ca_identity.user_group g USING(group_id) WHERE g.group_code='viewer' AND a.can_view;") == '1'
        print('PASS one audit event and no direct group INSERT grant')
    finally:
        try:
            run('stop','--time','5',network)
        finally:
            run('network','rm',network)
