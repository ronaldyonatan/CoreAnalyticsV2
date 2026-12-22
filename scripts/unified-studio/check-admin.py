"""Run inside local voice-auth via stdin. All test writes roll back."""
import os
from contextlib import nullcontext
from unittest.mock import patch
from uuid import uuid4

from flask import Flask
from app.routes import local_saas_admin as admin

assert os.getenv('CORE_LOCAL_STUDIO_BRIDGE') == 'YES_LOCAL_ONLY'
assert os.getenv('CORE_IDENTITY_PG_HOST') == 'postgres-db'
app = Flask(__name__)
app.testing = True
app.register_blueprint(admin.admin_bp)
path = '/api/studio/saas-admin'
origin = 'http://localhost:8080'
headers = {'Origin':origin,'X-CSRF-Token':'local-fixture'}
client = app.test_client()
assert client.get(path,base_url=origin).status_code == 401
client.set_cookie('core_session','pg.fixture')
client.set_cookie('core_csrf','local-fixture')
with admin.identity_connect(application_name='local_admin_test') as db:
    with db.transaction(force_rollback=True):
        db.execute('SET TRANSACTION READ WRITE')
        actor = db.execute("""SELECT ug.user_id FROM ca_identity.user_group_member ug
            JOIN ca_identity.user_group g USING(group_id) WHERE g.group_code='ADMIN' LIMIT 1""").fetchone()[0]
        assert admin.allowed(db,actor)
        with patch.object(admin,'identity_connect',return_value=nullcontext(db)), \
             patch.object(admin,'current_session',return_value={'user_id':str(uuid4())}) as session:
            assert client.get(path,base_url=origin).status_code == 403
            assert client.post(path,base_url=origin,headers=headers,json={}).status_code == 403
            session.return_value={'user_id':str(actor)}
            assert client.get(path+'?access=1',base_url=origin).json=={'allowed':True}
            result=client.get(path,base_url=origin)
            assert result.status_code==200 and 'no-store' in result.headers['Cache-Control']
            orgs=result.json['organizations']
            assert all('slot' not in o and 'settings' not in o and 'logo' not in o for o in orgs)
            print('PASS authentication, permission checks, overview:',len(orgs))
            if orgs:
                org=orgs[0]
                update=dict(id=org['id'],revision=org['revision'],plan='Team',seats=12,gib=24)
                def post(**changes):
                    return client.post(path,base_url=origin,json=dict(update,**changes),headers=headers)
                assert client.post(path,base_url=origin,json=update).status_code==403
                assert post(seats=True).status_code==400 and post(gib=0).status_code==400
                assert post(plan='Unknown').status_code==400 and post(id=str(uuid4())).status_code==409
                assert post(revision=org['revision']+1).status_code==409
                assert post().status_code==200
                assert post().status_code==409
                updated=client.get(path,base_url=origin).json['organizations']
                assert updated[0]['seats']==12 and updated[0]['history'][0]['gib']==24
                assert updated[0]['revision']==org['revision']+1 and orgs[1:]==updated[1:]
                print('PASS CSRF, limits, history, concurrent revision guard')
    if orgs:
        assert admin.overview(db)['organizations'][0]['revision']==org['revision']
        print('PASS rollback')
