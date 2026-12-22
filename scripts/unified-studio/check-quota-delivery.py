"""Local control DB, ephemeral organization and session. Entire fixture rolls back."""
import os
import secrets
from contextlib import ExitStack, nullcontext
import re
from app.services import local_quota_delivery as d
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
        assert d.enabled()
        messages=[]
        class SMTP:
            def __init__(self,*args,**kwargs):
                self.secure='context' in kwargs
            def __enter__(self): return self
            def __exit__(self,*args): pass
            def starttls(self,context): self.secure=True
            def login(self,*args): assert self.secure
            def send_message(self,mail,to_addrs):
                assert self.secure and to_addrs==[slug+'@example.org']
                assert mail.get_body(('html',))
                messages.append(('email',mail.get_body(('plain',)).get_content()))
        def telegram(token,method,data):
            assert method=='sendMessage' and data['chat_id']=='12345678'
            assert data['parse_mode']=='HTML'
            messages.append(('telegram',data['text']))
            return True
        assert d.storage_bytes(dict(database=1,parquet=20,audit=3))==24
        assert d.storage_bytes(dict(database=1,parquet=20)) is None
        with ExitStack() as stack:
            for obj,attr,fake in [(org,'identity_connect',lambda **kwargs:nullcontext(db)),
                                  (d.alerts,'connect',lambda:nullcontext(db)),
                                  (d.smtplib,'SMTP',SMTP),(d.smtplib,'SMTP_SSL',SMTP),
                                  (d.alerts,'telegram',telegram)]:
                stack.enter_context(patch.object(obj,attr,fake))
            def api(op,channel='email',**args):
                return call('quota-channels',op=op,channel=channel,**args)
            assert api('status',slug='another-org').status_code==403
            assert api('status',actor=str(uuid4())).status_code==401
            settings=api('status').json['channels']
            assert all(settings[c]['available'] for c in d.CHANNELS)
            assert api('request','telegram',chat='-12345678').json['code']=='INVALID_CHAT'
            for channel in d.CHANNELS:
                res=api('request',channel,chat='12345678',email='someone-else@example.org')
                assert res.status_code==200,res.json.get('code')
                assert api('request',channel,chat='12345678').json['code']=='WAIT'
                assert messages[-1][0]==channel
                code=re.search(r'\d{6}',messages[-1][1])[0]
                assert api('verify',channel,code=str((int(code)+1)%1000000).zfill(6)).json['code']=='INVALID_CODE'
                assert api('verify',channel,code=code).json['channels'][channel]['verified']
                assert api('verify',channel,code=code).json['code']=='INVALID_CODE'
            print('PASS identity, OTP, throttling, private Telegram, TLS mail and HTML')
            messages.clear()
            # Restrict dispatch to the test fixture, even if another owner is enrolled.
            deliver=d.deliver
            stack.enter_context(patch.object(d,'deliver',side_effect=lambda key:
                deliver(key) if key[:2]==(tenant,actor) else None))
            dispatch=d.poll
            dispatch()
            assert not messages
            for _ in range(3):
                uid=uuid4()
                db.execute("""INSERT INTO ca_saas.account(id,email,full_name,password_hash)
                    VALUES(%s,%s,'Local QA','unused')""",(uid,str(uid)+'@example.org'))
                db.execute("INSERT INTO ca_saas.membership(account_id,org_id,role) VALUES(%s,%s,'Member')",(uid,tenant))
            dispatch()
            dispatch()
            assert len(messages)==2 and all('80%' in msg and '4 / 5' in msg for _,msg in messages)
            assert admin.change_plan(db,actor,dict(id=str(tenant),revision=0,plan='Trial',seats=4,gib=10))==(None,200)
            dispatch()
            dispatch()
            assert len(messages)==4 and '100%' in messages[-1][1]
            print('PASS warning, full seats and deduplication across polls')
            assert admin.change_plan(db,actor,dict(id=str(tenant),revision=1,plan='Team',seats=25,gib=10))==(None,200)
            storage=stack.enter_context(patch.object(d,"storage_bytes",return_value=8*d.GIB))
            with patch.object(d,'send_email',return_value='TEMP'):
                dispatch()
            assert len(messages)==5 and 'Storage · 80%' in messages[-1][1] and 'Pengguna' not in messages[-1][1]
            assert api('status').json['channels']['email']['outcome']=='retry'
            db.execute("UPDATE ca_saas.quota_channel SET retry_at=now() WHERE org_id=%s AND channel='email'",(tenant,))
            dispatch()
            assert len(messages)==6 and messages[-1][0]=='email'
            storage.return_value=None
            dispatch()
            storage.return_value=8*d.GIB
            dispatch()
            assert len(messages)==6
            storage.return_value=10*d.GIB
            dispatch()
            dispatch()
            assert len(messages)==8 and 'Storage · 100%' in messages[-1][1]
            storage.return_value=6*d.GIB
            dispatch()
            storage.return_value=8*d.GIB
            dispatch()
            assert len(messages)==10
            print('PASS storage, unknown reading, escalation, recovery and independent retry')
            assert api('disconnect','telegram').status_code==200
            storage.return_value=10*d.GIB
            dispatch()
            assert len(messages)==11 and messages[-1][0]=='email'
            db.execute("UPDATE ca_saas.membership SET role='Admin' WHERE org_id=%s AND account_id=%s",(tenant,actor))
            assert api('status').status_code==403
            assert not db.execute("SELECT FROM ca_saas.quota_channel WHERE org_id=%s",(tenant,)).fetchone()
            print('PASS disconnect and owner revocation')
    assert db.execute('SELECT 1 FROM ca_saas.organization WHERE slug=%s',(slug,)).fetchone() is None
    print('PASS rollback, zero outbound requests')
