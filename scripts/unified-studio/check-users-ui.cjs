// Use the local UI and Flask routes, with one rollback-only PostgreSQL transaction.
// No external requests, real cookies or outbound emails.
const {chromium}=require('playwright-core');
const assert=require('node:assert/strict');
const {spawn,execFileSync}=require('node:child_process');
const {createInterface}=require('node:readline');
const {randomUUID}=require('node:crypto');
const base='http://localhost:8080';
const docker=['--context','desktop-linux'];
assert.ok(execFileSync('docker',[...docker,'context','inspect','desktop-linux','--format','{{.Endpoints.docker.Host}}'],{encoding:'utf8'}).startsWith('unix://'));
const fixture=String.raw`
import os,sys,json,secrets
from contextlib import contextmanager
from unittest.mock import patch
from flask import Flask
from app.routes import local_organizations as org
from app.services import local_quota_delivery as delivery
assert os.environ['CORE_IDENTITY_PG_HOST']=='postgres-db' and os.environ['CORE_LOCAL_ORGANIZATIONS']=='YES_LOCAL_ONLY'
app=Flask(__name__)
app.register_blueprint(org.org_bp)
app.testing=True
client=app.test_client()
slug='test-'+secrets.token_hex(6)
@contextmanager
def nested(**kwargs):
    with db.transaction():
        class TestConnection:
            def execute(self,query,*params):
                if query!='SET TRANSACTION READ WRITE':
                    return db.execute(query,*params)
        yield TestConnection()
def post(action,body):
    res=client.post('/api/local-org/'+action,base_url='http://localhost:8080',
        headers={'Origin':'http://localhost:8080','X-Core-Organization':'local'},json=body)
    cookie=client.get_cookie(org.COOKIE,path=org.COOKIE_PATH)
    if cookie:
        client.set_cookie(org.COOKIE,cookie.value,path='/api/local-org')
    return dict(status=res.status_code,json=res.json)
def send(data):
    print('QA '+json.dumps(data),flush=True)
with org.identity_connect(application_name='local_user_ui') as db:
    with db.transaction(force_rollback=True),patch.object(org,'identity_connect',nested),patch.object(delivery,'send_email',return_value=None) as mail:
        db.execute('SET TRANSACTION READ WRITE')
        manager=post('register',dict(name='QA Manager',email=slug+'@example.org',password='Qa1!'+secrets.token_hex(14)))['json']['user']['id']
        post('domain-start',dict(actor=manager,domain='example.org'))
        with patch.object(org,'txt_matches',return_value=True):
            post('domain-verify',dict(actor=manager,domain='example.org'))
        post('create',dict(actor=manager,slug=slug,name='PT Contoh Nusantara',modules=['Data Studio'],
            industry='Test',size='Small',country='Indonesia',zone='Asia/Jakarta',currency='IDR',language='English'))
        profile=post('save-group',dict(actor=manager,slug=slug,name='Finance',routes=['Datasets']))
        assert profile['status']==200
        send(slug)
        for line in sys.stdin:
            action,data=json.loads(line)
            if action=='mail':
                send(mail.call_args.args[2].splitlines()[-1])
            elif action=='domain-verify':
                with patch.object(org,'txt_matches',return_value=True):
                    send(post(action,data))
            else:
                send(post(action,data))
    assert not db.execute('SELECT 1 FROM ca_saas.organization WHERE slug=%s',(slug,)).fetchone()
    send('rollback')
`;
(async()=>{
  const browser=await chromium.launch({channel:'chrome',headless:true});
  const proc=spawn('docker',[...docker,'exec','-i','coreanalyticsv2-voice-auth-1','python','-B','-c',fixture],{stdio:['pipe','pipe','inherit']});
  const queue=[];
  const next=()=>new Promise(resolve=>queue.push(resolve));
  createInterface({input:proc.stdout}).on('line',line=>{if(line.startsWith('QA '))queue.shift()(JSON.parse(line.slice(3)))});
  proc.on('exit',code=>{if(code)process.exitCode=1});
  const rpc=(action,data={})=>{const response=next();proc.stdin.write(JSON.stringify([action,data])+'\n');return response};
  try{
    const slug=await next();
    const page=await browser.newPage({viewport:{width:1352,height:728},serviceWorkers:'block',reducedMotion:'reduce'});
    page.setDefaultTimeout(12000);
    const errors=[];
    page.on('pageerror',e=>errors.push(e.message.slice(0,100)));
    await page.route('**/*',async route=>{
      const req=route.request(),url=new URL(req.url());
      if(url.origin!==base)return route.abort();
      if(url.pathname.startsWith('/voice-api/api/local-org/') && req.method()==='POST')
        return route.fulfill(await rpc(url.pathname.split('/').pop(),req.postDataJSON()));
      if(req.method()==='GET'&&!url.pathname.startsWith('/voice-api/'))return route.continue();
      return route.abort();
    });
    const open=()=>page.goto(base+'/?core_view=organization',{waitUntil:'domcontentloaded'});
    const verify=async domain=>{
      await page.locator('[data-action=domain-start]').click();
      await page.getByText('_coreanalytics.'+domain,{exact:true}).waitFor();
      await page.locator('[data-action=domain-verify]').click();
      await page.getByText('DNS verified',{exact:true}).waitFor();
    };
    await open();
    await page.locator('[data-panel=users]').click();
    assert.equal(await page.locator('.org-picker option').count(),2);
    const add=page.locator('[data-action=add-user]');
    const form=page.locator('.ol-add-user');
    await add.click();
    await form.locator('[name=name]').fill('Dina QA');
    const email=slug+'-dina@example.org';
    const address=form.locator('[name=email]');
    await address.fill('wrong@sub.example.org');
    assert.ok(await address.evaluate(el=>!el.checkValidity()));
    await address.fill(email.split('@')[0]);
    assert.equal(await form.locator('[name=emailDomain]').inputValue(),'example.org');
    await form.locator('[name=group]').selectOption({label:'Finance'});
    if(process.env.CA_SCREEN)await page.screenshot({path:'/tmp/ca-create-user.png'});
    await form.locator('[type=submit]').click();
    const dialog=page.getByRole('alertdialog');
    const temporary=(await dialog.locator('p').textContent()).split('\n\n')[1];
    await dialog.locator('.ca-dialog-primary').click();
    await page.getByText('Dina QA',{exact:true}).waitFor();
    await open();
    await page.locator('[data-panel=organization]').click();
    await page.locator('.org-domains input').fill('alias.example.org');
    await verify('alias.example.org');
    await open();
    await page.locator('[data-panel=users]').click();
    await add.click();
    await form.locator('[data-method=invite]').click();
    await form.locator('[name=email]').fill(slug+'-invite@alias.example.org');
    assert.equal(await form.locator('[aria-label="Email domain"]').inputValue(),'alias.example.org');
    await form.locator('[name=group]').selectOption({label:'Finance'});
    await page.setViewportSize({width:390,height:844});
    await form.scrollIntoViewIfNeeded();
    assert.ok(await form.evaluate(el=>el.scrollWidth<=el.clientWidth+1));
    if(process.env.CA_SCREEN)await page.screenshot({path:'/tmp/ca-invite-user.png'});
    await form.locator('[type=submit]').click();
    await page.getByText('Resend email',{exact:true}).waitFor();
    const link=await rpc('mail');
    assert.ok(link.startsWith(base+'/?core_view=organization#invite='));
    await page.setViewportSize({width:1352,height:728});
    await page.goto(link,{waitUntil:'domcontentloaded'});
    const auth=page.locator('.org-auth');
    await auth.locator('[name=name]').fill('Invited QA');
    assert.equal(page.url(),base+'/?core_view=organization');
    const secret='QA!a1'+randomUUID();
    const complete=async()=>{
      await auth.locator('[name=password]').fill(secret);
      await auth.locator('[name=confirm]').fill(secret);
      await auth.locator('button').click();
      await page.locator('[data-panel="Data Studio"]').waitFor();
      assert.equal(await page.locator('[data-panel=users]').count(),0);
    };
    await complete();
    const login=await rpc('login',{email,password:temporary});
    assert.ok(login.json.passwordChange);
    await open();
    await complete();
    assert.equal((await rpc('register',{name:'QA New',email:slug+'@new.example.org',password:secret})).status,200);
    await open();
    await page.locator('[data-path=create]').click();
    await verify('new.example.org');
    assert.deepEqual(errors,[]);
    console.log('PASS onboarding and Owner domain verification with simulated TXT, alias selection');
    console.log('PASS Users desktop and mobile, Create User, group, email activation and forced password change');
  }finally{
    await browser.close();
    const done=next();
    proc.stdin.end();
    assert.equal(await done,'rollback');
    console.log('PASS local fixtures rolled back');
  }
})().catch(e=>{console.error(e);process.exitCode=1});
