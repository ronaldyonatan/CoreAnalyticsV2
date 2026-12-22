// Browser contract against the Docker Desktop build. Authentication and email are simulated.
const {chromium}=require('playwright-core');
const assert=require('node:assert/strict');
const base='http://localhost:8080';
const avatarImage=require('node:fs').readFileSync(require('node:path').join(__dirname,'../../voice-dashboard/img/logo.png'),'base64');
const avatarRequests=[];
const user={id:'22222222-2222-4222-8222-222222222222',name:'QA',email:'qa@example.org'};
const organizations=[{slug:'satu',name:'Organisasi Satu',role:'Owner'},{slug:'dua',name:'Organisasi Dua',role:'Member'}];
const tenant=o=>({...o,settings:{currency:'IDR',zone:'Asia/Jakarta'},groups:[],menu:{'Data Studio':['Datasets']},
  modules:['Data Studio'],requests:[],invitations:[],count:1,nativeStudio:true,studioState:'ready'});
(async()=>{
 const browser=await chromium.launch({channel:'chrome',headless:true});
 try {
  const page=await browser.newPage({viewport:{width:1440,height:820},serviceWorkers:'block',reducedMotion:'reduce'});
  page.setDefaultTimeout(12000);
  let session=null,classic=false,failLogout=false;
  page.on('dialog',dialog=>{errors.push('Unexpected browser dialog: '+dialog.type()); void dialog.dismiss();});
  const calls=[],errors=[];
  page.on('pageerror',e=>errors.push(e.message.slice(0,120)));
  await page.route('**/*',route=>{
    const req=route.request(),url=new URL(req.url());
    if(url.origin!==base) return route.abort();
    if(req.method()==='GET'&&!url.pathname.startsWith('/voice-api/'))return route.continue();
    const json=(json,status=200)=>route.fulfill({json,status});
    const path=url.pathname;
    if(path.includes('/user-appearance/')){
      const slug=session?.active?.slug;
      assert.equal(path,'/voice-api/api/local-org/native/'+slug+'/'+user.id+'/user-appearance/'+user.id);
      assert.equal(req.headers()['x-core-organization'],'local');
      avatarRequests.push(slug);
      return json({success:true,data:{color:'#174979',image:slug==='satu'?avatarImage:null}});
    }
    if(path.startsWith('/voice-api/api/local-org/')){
      assert.equal(req.headers()['x-core-organization'],'local');
      const action=path.split('/').pop(),data=req.postDataJSON();
      if(action==='login'){
        calls.push('email');
        assert.equal(data.email,user.email);
        if(data.password==='incorrect')return json({code:'CREDENTIALS'},401);
        session={user,organizations,internalAdmin:true,bound:true,active:null,issued:[],pending:[]};
      }
      if(action==='switch'){
        assert.equal(data.actor,user.id);
        session.active=tenant(organizations.find(o=>o.slug===data.slug));
      }
      if(action==='logout')session=null;
      if(action==='recovery-request'){calls.push(action);return json({success:true});}
      return json(session||{user:null});
    }
    if(path==='/voice-api/api/auth/login'){
      calls.push('username');
      assert.equal(req.postDataJSON().username,'qa');
      return json({success:false,code:'INVALID_CREDENTIALS'},401);
    }
    if(path==='/voice-api/api/auth/session')return classic?json({success:true,code:'SESSION_VALID',
      user:{user_id:'classic',username:'qa'},access:{groups:[],menus:[{route_key:'my_account'}]}}):json({success:false},401);
    if(path==='/voice-api/api/auth/logout'){
      if(failLogout)return json({success:false},503);
      classic=false;
      return json({success:true,code:'LOGGED_OUT'});
    }
    return json({});
  });
  const skip=()=>page.locator('.login-tour-skip').first().click({timeout:1800}).catch(()=>{});
  const username=page.locator('input[autocomplete=username]').first();
  await page.goto(base+'/?core_view=login',{waitUntil:'domcontentloaded'});
  await page.locator('[data-tour=login-auth-modes]').waitFor();
  await skip();
  const tabs=page.locator('[data-tour=login-auth-modes] button');
  assert.equal(await tabs.count(),2);
  await tabs.last().click();
  const password=page.locator('input[autocomplete=current-password]');
  assert.equal(await page.locator('a[href*="core_view=organization"]').count(),0);
  // CSS zoom below and above 1 must not scale the WebGL canvas twice.
  await page.locator('.login-neural-stage canvas').waitFor();
  for (const [width,height] of [[1352,728],[1920,1080],[1440,820]]) {
    await page.setViewportSize({width,height});
    const aligned=await page.locator('.login-neural-stage').evaluate(stage=>{
      const box=stage.getBoundingClientRect();
      const canvas=stage.querySelector('canvas').getBoundingClientRect();
      const center=el=>{const r=el.getBoundingClientRect();return r.left+r.width/2;};
      const anchor=box.left+box.width*.73;
      return Math.abs(canvas.width-box.width)<1 && Math.abs(canvas.height-box.height)<1
        && Math.abs(center(stage.lastElementChild)-anchor)<1
        && Math.abs(center(stage.nextElementSibling)-anchor)<1;
    });
    assert.ok(aligned,'Cosmic Black alignment at '+width);
  }
  await username.fill('qa');
  await password.fill('fixture');
  await Promise.all([page.waitForResponse(r=>r.url().endsWith('/api/auth/login')),password.press('Enter')]);
  await username.fill(user.email);
  await page.locator('[data-tour=login-forgot-password]').click();
  await Promise.all([page.waitForResponse(r=>r.url().endsWith('recovery-request')),page.locator('form button[type=submit]').first().click()]);
  assert.deepEqual(calls,['username','recovery-request']);
  await page.goto(base+'/?core_view=organization',{waitUntil:'domcontentloaded'});
  await username.waitFor();
  await skip();
  assert.ok(page.url().includes('core_view=login'));
  await username.fill(user.email);
  await password.fill('fixture');
  await password.fill('incorrect');
  await password.press('Enter');
  await page.locator('[role=status]').filter({hasText:/Incorrect email|Email atau sandi/}).first().waitFor();
  await password.fill('fixture');
  if(process.env.CA_SCREEN)await page.screenshot({path:'/tmp/ca-new-login.png'});
  await password.press('Enter');
  await page.locator('[data-org=satu]').waitFor();
  assert.deepEqual(calls,['username','recovery-request','email','email']);
  assert.equal(await page.locator('[data-org=active]').count(),0);
  if(process.env.CA_SCREEN)await page.screenshot({path:'/tmp/ca-new-choose.png'});
  await page.setViewportSize({width:390,height:844});
  assert.ok(await page.locator('.org-choices').evaluate(el=>el.scrollWidth<=el.clientWidth+1));
  await page.setViewportSize({width:1440,height:820});
  await page.locator('[data-org=satu]').click();
  const picker=page.locator('select[data-org=active]');
  await picker.waitFor();
  assert.equal(await picker.inputValue(),'satu');
  if(process.env.CA_SCREEN)await page.screenshot({path:'/tmp/ca-new-switch.png'});
  const more=page.locator('.lobby-more-trigger');
  const profile=page.locator('.workspace-profile');
  await more.click();
  assert.equal(await profile.locator('div span').innerText(),organizations[0].name);
  await profile.locator('img').evaluate(el=>el.decode());
  await page.keyboard.press('Escape');
  await picker.selectOption('dua');
  await page.waitForFunction(()=>document.querySelector('select[data-org=active]')?.value==='dua');
  await more.click();
  await page.waitForFunction(()=>getComputedStyle(document.querySelector('.workspace-profile .ownership-avatar')).backgroundColor==='rgb(23, 73, 121)');
  assert.deepEqual(avatarRequests,['satu','dua']);
  assert.equal(await profile.locator('strong').innerText(),user.name);
  assert.equal(await profile.locator('div span').innerText(),organizations[1].name);
  assert.equal(await profile.locator('.ownership-avatar').innerText(),'Q');
  assert.equal(await profile.locator('img').count(),0);
  console.log('PASS active organization photo, organization switch and initials fallback');
  await page.locator('[data-action=logout]').click();
  await username.waitFor();
  assert.equal(session,null);
  await page.locator('[data-action=register]').click();
  await page.locator('input[name=confirm]').waitFor();
  await page.locator('.su-login a').click();
  await username.waitFor();
  classic=true;
  await page.goto(base+'/?core_view=app',{waitUntil:'domcontentloaded'});
  await page.locator('.core-tour-skip').first().click({timeout:3000}).catch(()=>{});
  const organizationLogin=page.getByRole('button',{name:'Organizations',exact:true});
  const dialog=page.getByRole('alertdialog');
  await organizationLogin.click();
  await dialog.waitFor();
  if(process.env.CA_SCREEN)await page.screenshot({path:'/tmp/ca-org-confirm.png'});
  await page.keyboard.press('Escape');
  await dialog.waitFor({state:'detached'});
  assert.ok(classic);
  assert.ok(await organizationLogin.evaluate(el=>document.activeElement===el));
  await organizationLogin.click();
  await dialog.getByRole('button',{name:'Cancel'}).click();
  await dialog.waitFor({state:'detached'});
  assert.ok(classic);
  failLogout=true;
  await more.click();
  await page.locator('[data-action=logout]').click();
  await dialog.getByText(/Sign out failed/).waitFor();
  await dialog.getByRole('button',{name:'Close',exact:true}).click();
  await dialog.waitFor({state:'detached'});
  assert.ok(classic);
  failLogout=false;
  await page.locator('.lobby-theme-switcher .ds-theme-trigger').click();
  await page.getByRole('menuitemradio').filter({hasText:'Static bright blue'}).click();
  await more.click();
  await page.locator('.lobby-more-panel select').selectOption('id');
  await page.setViewportSize({width:390,height:844});
  await page.getByRole('button',{name:'Organisasi',exact:true}).click();
  await dialog.getByText('Masuk ke organisasi',{exact:true}).waitFor();
  assert.ok(await dialog.evaluate(el=>el.scrollWidth<=el.clientWidth+1));
  if(process.env.CA_SCREEN)await page.screenshot({path:'/tmp/ca-mobile-confirm.png'});
  await dialog.getByRole('button',{name:'Tutup dialog'}).click();
  assert.ok(classic);
  await more.click();
  await page.locator('.lobby-more-panel select').selectOption('en');
  await organizationLogin.click();
  await dialog.getByRole('button',{name:'Sign out and continue'}).click();
  await username.waitFor();
  assert.equal(classic,false);
  assert.deepEqual(errors,[]);
  console.log('PASS failed email never falls back, signup, mobile picker, classic Lobby to email login');
  console.log('PASS voice and manual tabs, username, email recovery, old link, email, chooser, Lobby switch and logout');
 } finally {await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
