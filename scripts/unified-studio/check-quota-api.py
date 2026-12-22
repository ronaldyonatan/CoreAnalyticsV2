"""Local control DB, ephemeral organization and session. Entire fixture rolls back."""
import os
import secrets
from contextlib import nullcontext
from uuid import uuid4
from unittest.mock import patch
from flask import Flask
from app.routes import local_organizations as org, local_studio_bridge as bridge
from app.routes import local_saas_admin as admin

assert os.environ['CORE_LOCAL_STUDIO_BRIDGE']=='YES_LOCAL_ONLY'
assert os.environ['CORE_IDENTITY_PG_HOST']=='postgres-db'
app = Flask(__name__)
app.register_blueprint(org.org_bp)
app.testing = True
client = app.test_client()
origin = 'http://localhost:8080'
headers = {'Origin':origin,'X-Core-Organization':'local'}
prefix = '/api/local-org/'
token = secrets.token_urlsafe(32)
client.set_cookie(org.COOKIE,token)
slug = 'quota-'+uuid4().hex

with org.identity_connect(application_name='local_quota_test') as db:
    with db.transaction(force_rollback=True):
        db.execute('SET TRANSACTION READ WRITE')
        actor = uuid4()
        db.execute("""INSERT INTO ca_saas.account (id,email,full_name,password_hash)
            VALUES (%s,%s,'Local QA','not-a-password')""",(actor,slug+'@example.org'))
        org.verify_domain(db,actor,None,slug+'@example.org',{'domain':'example.org'},'domain-start')
        with patch.object(org,'txt_matches',return_value=True):
            org.verify_domain(db,actor,None,slug+'@example.org',{'domain':'example.org'},'domain-verify')
        tenant = org.create_org(db,actor,dict(slug=slug,name='Local quota test',modules=['Data Studio'],
            industry='QA',size='Small',country='Indonesia',zone='Asia/Jakarta',currency='IDR',language='English'),[])
        db.execute("""INSERT INTO ca_saas.login_session(digest,account_id,org_id) VALUES(%s,%s,%s)""",
                   (org.digest(token),actor,tenant))
        def call(action,**changes):
            return client.post(prefix+action,base_url=origin,headers=headers,
                json=dict(dict(actor=str(actor),slug=slug),**changes))
        with patch.object(org,'identity_connect',return_value=nullcontext(db)):
            assert call('quota',slug='another-org').status_code==403
            assert call('quota',actor=str(uuid4())).status_code==401
            assert call('quota').json['quota']['members']==1
            assert call('session').json['active']['quota']['seats']==5
            assert admin.change_plan(db,actor,dict(id=str(tenant),revision=0,plan='Trial',seats=1,gib=2))==(None,200)
            assert call('quota').json['quota']['gib']==2
            with db.transaction(force_rollback=True):
                res=call('invite',email='fixture@example.org',role='Member')
                assert res.status_code==409 and res.json['code']=='SEAT_QUOTA'
            assert call('quota').json['quota']['seats']==1
            assert not db.execute('SELECT FROM ca_saas.invitation WHERE org_id=%s',(tenant,)).fetchone()
            print('PASS owner, session and organization binding, plan change and full-seat API')
        assert bridge.grows_storage('POST','studio/native-pipeline-drafts/id/runs')
        assert bridge.grows_storage('POST','studio/native-connections/stored-datasets/id/refresh')
        assert not bridge.grows_storage('POST','studio/native-pipeline-drafts/jobs/id/cancel')
        assert not bridge.grows_storage('GET','studio/native-charts')
    assert db.execute('SELECT 1 FROM ca_saas.organization WHERE slug=%s',(slug,)).fetchone() is None
    print('PASS rollback and Studio write classification')
