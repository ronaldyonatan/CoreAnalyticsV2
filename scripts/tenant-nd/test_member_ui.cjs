// Production UI with a disposable account on the loopback Docker trial only.
const {chromium}=require('playwright-core');
const assert=require('node:assert/strict');
const {randomBytes}=require('node:crypto');
const base='http://127.0.0.1:18094';
const slug='nitrasanata-dharma';
const prefix='/voice-api/api/';
const main='/?core_view=login&mode=manual';
const native=prefix+'auth/login', member=prefix+'nd/login';
async function admin(action, payload={}) {
  const response=await fetch(base+prefix+'nd/'+action, {
    method:'POST', redirect:'error', headers:{
      Origin:base,'Content-Type':'application/json','X-Core-Scope':'internal',
      'X-Core-Organization':slug,Cookie:'core_session=pg.'+'a'.repeat(64)
    }, body:JSON.stringify({slug,...payload})
  });
  assert.equal(response.status,200,action);
  return response.json();
}
(async()=>{
  const actor=(await admin('session')).user.id;
  const email='trial-'+randomBytes(7).toString('hex')+'@jec.co.id';
  const account=await admin('create-user',{actor,email,role:'Analyst',name:'Local Analyst'});
  const id=account.active.members.find(m=>m.email===email).id;
  let browser,team;
  try {
    browser=await chromium.launch({channel:'chrome',headless:true});
    const page=await browser.newPage({viewport:{width:1352,height:728},reducedMotion:'reduce',serviceWorkers:'block'});
    page.setDefaultTimeout(12000);
    const routes=[];
    await page.route('**/*',route=>{
      const url=new URL(route.request().url());
      if(url.origin!==base)return route.abort();
      if([native,member].includes(url.pathname))routes.push(url.pathname);
      if(url.pathname===native)return route.fulfill({status:401,json:{success:false,code:'INVALID_CREDENTIALS'}});
      return route.continue();
    });
    async function signIn(identifier,password){
      await page.locator('input[name=username]').fill(identifier);
      const pwd=page.locator('input[name=password]');
      await pwd.fill(password);
      const response=page.waitForResponse(r=>[native,member].includes(new URL(r.url()).pathname));
      await pwd.press('Enter');
      const r=await response;
      console.log('Login route',new URL(r.url()).pathname,r.status());
      return r.status();
    }
    async function openMain(){
      await page.goto(base+main);
      const manual=page.getByRole('button',{name:/manual access|akses manual/i});
      await manual.waitFor();
      if(!await page.locator('input[name=username]').isVisible())await manual.click();
      await page.locator('input[name=username]').waitFor();
    }
    await openMain();
    await signIn('ronald',randomBytes(20).toString('hex'));
    assert.deepEqual(routes,[native]);
    await openMain();
    await page.evaluate(()=>localStorage.setItem('coreanalytics-theme','solaris'));
    const result=await signIn(' '+email.toUpperCase()+' ',account.temporaryCredential.password);
    assert.deepEqual(routes,[native,member]);
    assert.equal(result,200);
    const form=page.locator('form.org-auth');
    await form.waitFor();
    assert.equal(await page.locator('html').getAttribute('data-theme'),'solaris');
    assert.equal(await page.locator('.org-entry').count(),0);
    for(const [width,height] of [[1352,728],[390,844],[320,640]]){
      await page.setViewportSize({width,height});
      await page.waitForTimeout(400);
      const box=await form.boundingBox();
      assert(box.x>=0 && box.x+box.width<=width+1 && box.y+box.height<=height,'password layout '+width);
      assert(await page.locator('.org-password-page').evaluate(el=>el.scrollWidth<=el.clientWidth+1));
      assert(await page.locator('#org-password-title').evaluate(el=>getComputedStyle(el).color===getComputedStyle(el.parentElement).color));
      if(process.env.CA_TRIAL_SCREENSHOTS)await page.screenshot({path:'.release-backups/tenant-nd/password-'+width+'.png'});
    }
    await page.setViewportSize({width:1352,height:728});
    for(const [name,key] of [['Quartz','quartz'],['Cosmic Black','cosmic-black']]){
      await page.locator('.org-password-page .ds-theme-trigger').click();
      await page.getByRole('menuitemradio',{name:new RegExp(name)}).click();
      await page.locator('html[data-theme="'+key+'"]').waitFor();
      if(process.env.CA_TRIAL_SCREENSHOTS){
        await page.waitForTimeout(450);
        await page.screenshot({path:'.release-backups/tenant-nd/password-'+key+'.png'});
      }
    }
    console.log('PASS themed password form, theme switching, desktop and mobile');
    const submit=form.locator('button[type=submit]');
    await submit.click();
    await form.getByRole('alert').waitFor();
    const personal=randomBytes(22).toString('hex')+'!aZ';
    await form.locator('input[name=password]').fill(personal);
    await submit.click();
    await form.getByRole('alert').waitFor();
    await form.locator('input[name=confirm]').fill(personal);
    await submit.click();
    const picker=page.locator('select[data-org=active]');
    await picker.waitFor();
    assert.equal(await picker.inputValue(),slug);
    assert.equal(await picker.locator('option[value=":native"]').count(),0);
    assert.equal(await page.getByRole('button',{name:'SaaS Admin'}).count(),0);
    assert.equal(await page.locator('[data-panel=users],[data-panel=groups]').count(),0);
    console.log('PASS initial password change and PT-only Lobby');
    await page.context().clearCookies();
    await page.goto(base+main+'&tenant='+slug);
    assert.equal(await signIn(email,personal),200);
    await picker.waitFor();
    await page.context().clearCookies();
    await openMain();
    assert.equal(await signIn(email,account.temporaryCredential.password),401);
    await page.getByText(/check your email|periksa email/i).first().waitFor();
    // First-visit onboarding used to reset the manual form to voice after 900 ms.
    await page.waitForTimeout(1150);
    assert(await page.locator('input[name=username]').isVisible());
    assert.equal(await page.locator('input[name=password]').inputValue(),'');
    assert.equal(await signIn(email,personal),200);
    await picker.waitFor();
    assert.deepEqual(routes,[native,member,member,member,member]);
    console.log('PASS PT link, temporary password invalidated, no fallback, member re-login');
    const ctx=await browser.newContext({viewport:{width:1352,height:768},serviceWorkers:'block',reducedMotion:'reduce'});
    await ctx.addCookies([{name:'core_session',value:'pg.'+'a'.repeat(64),url:base,httpOnly:true}]);
    const internal=await ctx.newPage();
    internal.setDefaultTimeout(12000);
    await internal.route('**/*',r=>new URL(r.request().url()).origin===base?r.continue():r.abort());
    await internal.goto(base+'/?core_view=organization&scope=internal');
    await internal.locator('[data-panel=groups]').click();
    await internal.locator('[data-action=new-group]').click();
    const groupName='Trial UI '+randomBytes(6).toString('hex');
    const editor=internal.locator('.ol-editor');
    await editor.locator('[name=groupName]').fill(groupName);
    assert.equal(await editor.locator('fieldset input[type=checkbox]').count(),17);
    for(const value of ['Users','Groups & Access','Connections'])await editor.locator('input[value="'+value+'"]').check();
    await editor.locator('input[type=search]').fill(email);
    await editor.locator('input[value="'+id+'"]').check();
    for(const [width,height] of [[390,844],[1352,768]]){
      await internal.setViewportSize({width,height});
      await internal.waitForTimeout(390);
      const rect=await editor.locator('button[type=submit]').boundingBox();
      assert(rect.x>=0 && rect.x+rect.width<=width+1 && rect.y+rect.height<=height+1,'save button '+width);
      if(process.env.CA_TRIAL_SCREENSHOTS)await internal.screenshot({path:'.release-backups/tenant-nd/admin-group-'+width+'.png'});
    }
    await editor.locator('button[type=submit]').click();
    await internal.locator('[data-group="'+groupName+'"]').waitFor();
    team=(await admin('session')).active.groups.find(g=>g.name===groupName);
    assert(team);
    await page.reload();
    await page.locator('[data-panel=users]').waitFor();
    assert.equal(await picker.locator('option[value=":native"]').count(),0);
    await page.locator('[data-panel=groups]').click();
    assert(await page.locator('[data-group="'+groupName+'"]').isDisabled());
    await page.locator('[data-action=new-group]').click();
    assert.equal(await page.locator('.ol-admin-access').count(),0);
    assert.equal(await page.locator('.ol-columns fieldset input').count(),1);
    assert.equal(await page.locator('.ol-columns fieldset input').getAttribute('value'),'Connections');
    console.log('PASS internal admin → PT delegation → business menus only, no self-escalation');
    await page.reload();
    await page.locator('[data-panel=account]').click();
    await page.locator('.account-avatar-save').click();
    await page.getByText('Avatar tersimpan.').waitFor();
    assert.equal(await page.getByText('Voice Identity',{exact:true}).count(),0);
    if(process.env.CA_TRIAL_SCREENSHOTS)await page.screenshot({path:'.release-backups/tenant-nd/member-account.png'});
    await page.locator('.my-account-tabs button').last().click();
    const security=page.locator('form.my-account-panel');
    const fresh=randomBytes(24).toString('hex')+'!bA';
    await security.locator('input').nth(0).fill(personal);
    await security.locator('input').nth(1).fill(fresh);
    await security.locator('input').nth(2).fill(fresh);
    await security.locator('button[type=submit]').click();
    await page.waitForURL(base+main);
    assert.equal(await signIn(email,fresh),200);
    await picker.waitFor();
    assert.equal(await picker.locator('option[value=":native"]').count(),0);
    console.log('PASS My Account, profile update and password change for local member only');
  } finally {
    if(browser)await browser.close();
    if(team)await admin('delete-group',{actor,id:team.id,revision:team.revision});
    await admin('member',{actor,id,enabled:false,role:'Analyst'});
  }
})().catch(err=>{console.error(err.name,err.stack?.split('\n').filter(l=>l.includes('test_member_ui.cjs:')).map(l=>l.split('test_member_ui.cjs:').pop()),err.message.split('Call log:')[0].slice(0,250));process.exitCode=1});

