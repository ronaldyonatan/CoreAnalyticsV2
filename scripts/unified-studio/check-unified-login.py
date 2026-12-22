"""Exercise the real local SaaS API on rollback-only accounts. Never send mail."""
import os
import re
import secrets
from contextlib import contextmanager
from unittest.mock import patch
from uuid import uuid4
from flask import Flask
from app.routes import local_organizations as org, local_studio_bridge
from app.services import local_quota_delivery as delivery

assert os.environ['CORE_IDENTITY_PG_HOST']=='postgres-db'
assert os.environ['CORE_LOCAL_ORGANIZATIONS']=='YES_LOCAL_ONLY'
app=Flask(__name__)
app.register_blueprint(org.org_bp)
app.testing=True
origin='http://localhost:8080'
client=app.test_client()
prefix='test-'+uuid4().hex[:15]
email=prefix+'@example.org'
secret='Qa!1'+secrets.token_hex(12)
with patch('requests.Session') as session:
    get=session.return_value.__enter__.return_value.get
    answer=dict(type=16,name='_coreanalytics.example.org.',data='"test-token"')
    response=get.return_value.json
    response.return_value=dict(Status=0,Answer=[answer])
    assert org.txt_matches('example.org','test-token')
    assert get.call_args.kwargs['params']==dict(name='_coreanalytics.example.org',type='TXT')
    assert not org.txt_matches('example.org','wrong-token')
    assert not org.txt_matches('other.example.org','test-token')
    response.return_value=dict(Status=3)
    assert not org.txt_matches('example.org','test-token')
    response.return_value=dict(Status=2)
    try:
        org.txt_matches('example.org','test-token')
        raise AssertionError('DNS error accepted')
    except org.Problem as error:
        assert error.code=='DNS_UNAVAILABLE'
print('PASS simulated DNS responses, exact record name and token')
with org.identity_connect(application_name='local_test_unified_login') as db:
    @contextmanager
    def nested(**kwargs):
        # Savepoints keep failing business operations atomic inside the test.
        with db.transaction():
            class Transaction:
                def execute(self,sql,*params):
                    if sql!='SET TRANSACTION READ WRITE':
                        return db.execute(sql,*params)
            yield Transaction()
    with db.transaction(force_rollback=True), patch.object(org,'identity_connect',nested), patch.object(local_studio_bridge,'identity_connect',nested), patch.object(delivery,'send_email',return_value=None) as mail:
        db.execute('SET TRANSACTION READ WRITE')
        def post(action,status=200,**payload):
            res=client.post('/api/local-org/'+action,base_url=origin,
                headers={'Origin':origin,'X-Core-Organization':'local'},json=payload)
            assert res.status_code==status,(action,res.status_code,res.json.get('code'))
            if action in ('login','register','activate','set-password') and status==200:
                # Nginx strips /voice-api, Flask test client needs the cookie scoped to its path.
                cookie=client.get_cookie(org.COOKIE,path=org.COOKIE_PATH)
                client.set_cookie(org.COOKIE,cookie.value,path='/api/local-org')
            return res.json
        user=post('register',name='Local QA',email=email,password=secret)['user']['id']
        def prove(account,domain,slug=None):
            start=dict(actor=account,domain=domain,slug=slug)
            token=post('domain-start',**start)['domainProof']['token']
            with patch.object(org,'txt_matches',return_value=False):
                post('domain-verify',409,**start)
            with patch.object(org,'txt_matches',return_value=True) as check:
                post('domain-verify',**start)
                check.assert_called_once_with(domain,token)
        def create(label,account=user,domain='example.org'):
            payload=dict(actor=account,name=label,slug=prefix+label,modules=['Data Studio'],
                industry='Test',size='Small',country='Indonesia',zone='Asia/Jakarta',currency='IDR',language='English')
            assert post('create',409,**payload)['code']=='DOMAIN_REQUIRED'
            prove(account,domain)
            post('create',403,**payload,team=[dict(email='test@gmail.com',role='Admin')])
            assert post('create',**payload)['active']['domains']==[dict(name=domain,primary=True,verified=True)]
        create('a')
        assert post('login',email=email.upper(),password=secret)['active']['slug']==prefix+'a'
        a=prefix+'a'
        b=prefix+'b'
        other=post('register',name='Second PT',email=b+'@second.example.org',password=secret)['user']['id']
        create('b',other,'second.example.org')
        post('login',email=b+'@second.example.org',password=secret)
        group_b=post('save-group',actor=other,slug=b,name='Finance B',routes=['Datasets'])['active']['groups'][0]['id']
        post('login',email=email,password=secret)
        post('domain-start',409,actor=user,domain='second.example.org',slug=a)
        post('domain-start',403,actor=user,domain='other.example.org',slug=b)
        for invalid in ('x,y@example.org','x..y@example.org','x@example.org@example.org'):
            post('invite',400,actor=user,slug=a,email=invalid,role='Member')
        for rejected in ('gmail.com','sub.example.org','example.org.invalid','badexample.org'):
            for op in ('invite','create-user'):
                post(op,403,actor=user,slug=a,email='x@'+rejected,role='Admin',name='Test',internal_admin=True)
        assert mail.call_count==0
        prove(user,'alias.example.org',a)
        assert post('session')['active']['domains'][1]['name']=='alias.example.org'
        print('PASS signup proof, exact domain, alias, duplicate PT and no outbound on mismatch')
        post('switch',403,actor=user,slug=b)
        post('switch',401,actor=str(uuid4()),slug=a)
        post('quota',403,actor=user,slug=b)
        post('invite',403,actor=user,slug=b,email='dummy@example.org',role='Member')
        post('save-group',403,actor=user,slug=a,members=[other],name='Cross PT',routes=[])
        for action in ('join','request','create'):
            post(action,403,actor=user,slug=b,code='test')
        res=client.get('/api/local-org/native/'+b+'/'+user+'/studio/native-connections',base_url=origin,
            headers={'Origin':origin,'X-Core-Organization':'local'})
        assert res.status_code==403
        group=post('save-group',actor=user,slug=a,name='Finance A',routes=['Datasets'])['active']['groups'][0]['id']
        member=prefix+'-direct@example.org'
        body=dict(actor=user,slug=a,role='Analyst',email=member,name='Direct QA')
        post('create-user',409,group=group_b,**body)
        post('create-user',403,**{**body,'slug':b})
        profile=post('create-user',group=group,**body)
        temporary=profile['temporaryCredential']['password']
        post('create-user',409,**body)
        assert 'temporaryCredential' not in post('session')
        info=post('login',email=member,password=temporary)
        uid=info['user']['id']
        assert info['passwordChange'] and not info['active'] and not info['organizations']
        post('switch',403,actor=uid,slug=a)
        post('quota',403,actor=uid,slug=a)
        post('set-password',400,actor=uid,password=temporary)
        active=post('set-password',actor=uid,password=secret)['active']
        assert active['menu']=={'Data Studio':['Datasets']} and active['slug']==a
        post('login',401,email=member,password=temporary)
        post('invite',403,actor=uid,slug=a,email='dummy@example.org',role='Member')
        post('login',email=email,password=secret)
        post('member',actor=user,slug=a,id=uid,enabled=False,role='Member')
        blocked=post('login',email=member,password=secret)
        assert not blocked['active'] and blocked['bound']
        post('request',403,actor=uid,slug=b)
        post('login',email=email,password=secret)
        print('PASS isolation, disabled seat, forced password change, group assignment and Studio denial')
        guest=prefix+'-invite@alias.example.org'
        args=dict(actor=user,slug=a,email=guest,role='Member',group=group)
        mail.return_value='CONFIG'
        post('invite',503,**args)
        assert not post('session')['active']['invitations']
        mail.return_value=None
        assert not post('invite',**args)['issued']
        code=mail.call_args.args[2].split('#invite=')[1]
        assert post('invitation-info',code=code)['organization']=='a'
        post('activate',403,email=email,password=secret,code=code)
        profile=post('activate',email=guest,name='Invited',password=secret,code=code)
        assert profile['active']['menu']=={'Data Studio':['Datasets']}
        post('activate',403,email=guest,name='Invited',password=secret,code=code)
        post('login',email=b+'@second.example.org',password=secret)
        post('invite',403,actor=other,slug=b,email=guest,role='Admin')
        # An outstanding invitation becomes unusable once another PT admits the account.
        waiting=prefix+'-waiting@example.org'
        post('invite',403,actor=other,slug=b,email=waiting,role='Member')
        post('login',email=email,password=secret)
        post('invite',actor=user,slug=a,email=waiting,role='Member')
        older=mail.call_args.args[2].split('#invite=')[1]
        applicant=post('register',email=waiting,name='Pending QA',password=secret)['user']['id']
        post('request',403,actor=applicant,slug=b)
        post('domain-start',409,actor=applicant,domain='example.org')
        post('request',actor=applicant,slug=a)
        post('login',email=email,password=secret)
        accepted=post('approve',actor=user,slug=a,id=applicant)
        assert not any(m['id']==applicant for m in accepted['active']['members'])
        fresh=mail.call_args.args[2].split('#invite=')[1]
        post('activate',email=waiting,code=fresh,password=secret)
        post('activate',403,email=waiting,code=older,password=secret)
        post('join',403,actor=applicant,code=older)
        assert post('session')['active']['slug']==a
        # Customer Admin cannot promote another Admin or request internal status.
        post('login',email=email,password=secret)
        post('member',actor=user,slug=a,id=applicant,enabled=True,role='Admin')
        admin=post('login',email=waiting,password=secret)
        assert not admin['internalAdmin']
        post('domain-start',403,actor=applicant,slug=a,domain='admin.example.org')
        post('switch',403,actor=applicant,slug=b,internalAdmin=True)
        post('create-user',403,actor=applicant,slug=a,name='No',role=' Admin ',email=prefix+'-x@example.org')
        post('member',403,actor=applicant,slug=a,id=applicant,role='Admin',enabled=True)
        post('login',email=email,password=secret)
        print('PASS pending approval, stale invitation, customer Admin boundaries')
        print('PASS simulated email, delivery failure rollback, activation, one-time use, recipient binding')
        mail.reset_mock()
        post('recovery-request',identifier=email)
        post('recovery-request',identifier=email)
        assert mail.call_count==1 and mail.call_args.args[0]==email
        code=re.search(r'\d{6}',mail.call_args.args[2])[0]
        post('recovery-verify',400,identifier=email,code=str((int(code)+1)%1000000).zfill(6))
        token=post('recovery-verify',identifier=email,code=code)['reset_token']
        post('recovery-verify',400,identifier=email,code=code)
        new='Bb#1'+secrets.token_hex(12)
        post('recovery-reset',400,identifier=email,reset_token=token,new_password='weak')
        post('recovery-reset',identifier=email,reset_token=token,new_password=new)
        post('recovery-reset',400,identifier=email,reset_token=token,new_password=secret)
        assert post('session')['user'] is None
        post('login',401,email=email,password=secret)
        assert post('login',email=email,password=new)['user']['id']==user
        post('logout')
        assert post('session')['user'] is None
        print('PASS email recovery, OTP throttle and single use, session revocation and logout')
    assert not db.execute('SELECT 1 FROM ca_saas.account WHERE email=%s',(email,)).fetchone()
    print('PASS rollback, no real account changes or outbound email')
