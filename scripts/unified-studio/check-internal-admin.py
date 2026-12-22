"""Docker Desktop only. No external services, no committed identity or access changes."""
import os
import secrets
from contextlib import nullcontext
from uuid import uuid4
from unittest.mock import patch
from flask import Flask
from app.routes import local_organizations as org, local_saas_admin as admin

assert os.environ['CORE_LOCAL_STUDIO_BRIDGE']=='YES_LOCAL_ONLY'
assert os.environ['CORE_IDENTITY_PG_HOST']=='postgres-db'
app=Flask(__name__)
app.testing=True
app.register_blueprint(org.org_bp)
app.register_blueprint(admin.admin_bp)
client=app.test_client()
origin='http://localhost:8080'
url='/api/studio/saas-admin?reviewers=1'
headers={'Origin':origin,'X-CSRF-Token':'local-fixture'}
client.set_cookie('core_session','pg.fixture')
client.set_cookie('core_csrf','local-fixture')
prefix='qa-'+uuid4().hex[:12]
email=prefix+'@internal.example.org'
with admin.identity_connect(application_name='reviewer_qa') as db:
    with db.transaction(force_rollback=True),patch.object(admin,'identity_connect',return_value=nullcontext(db)), \
         patch.object(org,'identity_connect',return_value=nullcontext(db)),patch.object(admin,'current_session') as identity:
        db.execute('SET TRANSACTION READ WRITE')
        actor=next(row[0] for row in db.execute("SELECT user_id FROM ca_identity.user_group_member") if admin.allowed(db,row[0]))
        sid=db.execute("""INSERT INTO ca_identity.user_session(user_id,session_token_hash,auth_method,expires_at)
            VALUES(%s,%s,'PASSWORD',(clock_timestamp() AT TIME ZONE 'Asia/Jakarta')+interval '5 minutes')
            RETURNING session_id""",(actor,secrets.token_hex(32))).fetchone()[0]
        def post(status=200,**body):
            res=client.post(url,base_url=origin,headers=headers,json={'confirmed':True,'reason':'QA approval',**body})
            assert res.status_code==status,(res.status_code,res.json.get('code'))
            return res.json
        def login(action,**body):
            res=client.post('/api/local-org/'+action,base_url=origin,json=body,
                headers={'Origin':origin,'X-Core-Organization':'local'})
            if action in ('login','set-password'):
                cookie=client.get_cookie(org.COOKIE,path=org.COOKIE_PATH)
                client.set_cookie(org.COOKIE,cookie.value,path='/api/local-org')
            assert res.status_code==200,(action,res.status_code,res.json.get('code'))
            return res.json
        create=dict(action='create',name='Internal QA',email=email)
        identity.return_value=dict(user_id=str(uuid4()),session_id=str(sid))
        assert client.get(url,base_url=origin).status_code==403
        post(403,**create)
        identity.return_value=dict(user_id=str(actor),session_id=str(uuid4()))
        post(403,**create)
        identity.return_value=dict(user_id=str(actor),session_id=str(sid))
        assert client.post(url,base_url=origin,json=create).status_code==403
        post(400,confirmed=False,**create)
        post(400,**create,internal_admin=True)
        result=post(**create)
        person=result['selected']
        temp=result['temporaryPassword']
        def data(res):
            return next(p for p in res['people'] if p['id']==person)
        assert data(result)['companies']==[] and data(result)['temporary']
        post(409,**create)
        assert 'temporaryPassword' not in client.get(url,base_url=origin).json
        assert login('login',email=email,password=temp)['passwordChange']
        password='Qa!8'+secrets.token_hex(16)
        assert not login('set-password',actor=person,password=password)['organizations']
        print('PASS platform session, CSRF, dedicated identity, no default PT and forced password change')
        def company(label):
            owner=uuid4()
            slug=prefix+label
            domain=slug+'.example.org'
            addr=slug+'@'+domain
            db.execute("""INSERT INTO ca_saas.account(id,email,full_name,password_hash)
                VALUES(%s,%s,'QA Owner','unused')""",(owner,addr))
            org.verify_domain(db,owner,None,addr,dict(domain=domain),'domain-start')
            with patch.object(org,'txt_matches',return_value=True):
                org.verify_domain(db,owner,None,addr,dict(domain=domain),'domain-verify')
            tenant=org.create_org(db,owner,dict(slug=slug,name='QA '+label,modules=['Data Studio'],
                industry='QA',size='Small',country='Indonesia',zone='Asia/Jakarta',currency='IDR',language='English'),[])
            return str(tenant),str(owner)
        a,owner=company('a')
        b,_=company('b')
        grant=dict(action='grant',person=person,company=a,revision=1)
        post(400,**dict(grant,person=owner))
        assert not any(p['id']==owner for p in client.get(url,base_url=origin).json['people'])
        assert data(post(**grant))['companies']==[a]
        assert login('session')['user'] is None
        assert login('login',email=email,password=password)['active']['slug']==prefix+'a'
        assert post(409,**dict(grant,company=b))['code']=='STALE'
        assert admin.change_plan(db,actor,dict(id=b,revision=0,plan='Trial',seats=1,gib=2))==(None,200)
        second=dict(grant,company=b,revision=2)
        assert post(409,**second)['code']=='SEAT_QUOTA'
        assert admin.change_plan(db,actor,dict(id=b,revision=1,plan='Trial',seats=2,gib=2))==(None,200)
        assert set(data(post(**second))['companies'])=={a,b}
        assert login('session')['user'] is None
        assert len(login('login',email=email,password=password)['organizations'])==2
        for label in ('a','b'):
            assert login('switch',actor=person,slug=prefix+label)['active']['role']=='Admin'
        print('PASS cross-domain PT switching, stale action and seat limits, customer account rejected')
        revoke=dict(second,revision=3,action='revoke')
        state=data(post(**revoke))
        assert state['companies']==[a] and state['revision']==4
        assert [x['op'] for x in state['history']]==['revoke','grant','grant','create']
        assert all(x['note']=='QA approval' and x['changed_by'] for x in state['history'])
        assert login('session')['user'] is None
        assert len(login('login',email=email,password=password)['organizations'])==1
        try:
            with db.transaction():
                db.execute("UPDATE ca_saas.membership SET enabled=true WHERE account_id=%s AND org_id=%s",(person,b))
            raise AssertionError('Internal access edited outside admin control')
        except Exception as exc:
            assert getattr(exc,'sqlstate',None)=='P5410'
        assert len(data(post(**dict(second,revision=4)))['companies'])==2
        print('PASS audit, revocation, session invalidation and explicit re-grant')
    assert not db.execute('SELECT FROM ca_saas.account WHERE email=%s',(email,)).fetchone()
    print('PASS rollback')
