// Browser fixtures use the deployed local bundle. Never submit a real plan or use a saved login.
const {chromium}=require('playwright-core');
const assert=require('node:assert/strict');
const base='http://localhost:8080';
const now=new Date().toISOString();
const plans={Trial:{seats:5,gib:10},Team:{seats:25,gib:100},Enterprise:{seats:100,gib:1000}};
const organizations=['Nusantara','Mitra Sehat','Sentosa'].map((name,i)=>({
  id:String(i),name,slug:name.toLowerCase().replace(' ','-'),created_at:now,plan:'Trial',revision:0,...plans.Trial,
  members:3+i,sessions:i,state:i===1?'building':'ready',deployment:'shared',history:[],
  usage:i===1?null:{database:11796480,parquet:14829736,audit:4096,jobs:13,failed:i,running:1,queued:0,lastJob:now}
}));
const sample={sampled_at:now,resources:{services:{API:{cpu:.4,ram:1e8},Scheduler:{cpu:.21,ram:3e7},PostgreSQL:{cpu:1.5,ram:6e8}},
  workers:0,workerLimit:6,readers:0,readerLimit:4}};
(async()=>{
 const browser=await chromium.launch({channel:'chrome',headless:true});
 try {
  const channels={email:{available:true,target:'demo@example.org'},telegram:{available:true,bot:'demo_bot'}};
  let quota={members:4,seats:5,plan:'Trial',gib:10,bytes:9*1024**3,blockedJobs:0,measuredAt:now};
  const people=[];
  const page=await browser.newPage({viewport:{width:1440,height:840},reducedMotion:'reduce',serviceWorkers:'block'});
  page.setDefaultTimeout(12000);
  page.on('pageerror',e=>console.log(e.message.slice(0,150)));
  await page.route('**/*',route=>{
    const req=route.request(), url=new URL(req.url());
    if(url.origin!==base) return route.abort();
    const json=payload=>route.fulfill({json:payload});
    if(url.pathname==='/voice-api/api/local-org/session') return json({
      user:{id:'demo',name:'Manager',email:'demo@example.org'},organizations:[{name:'Mitra',slug:'mitra',role:'Owner'}],
      pending:[],issued:[],active:{name:'Mitra',slug:'mitra',role:'Owner',menu:{'Data Studio':['Datasets']},modules:['Data Studio'],
        settings:{currency:'IDR',zone:'Asia/Jakarta'},groups:[],members:[],count:quota.members,invitations:[],requests:[],quota}});
    if(url.pathname==='/voice-api/api/local-org/quota-channels'){
      const {actor,slug,op,channel,code,chat}=req.postDataJSON();
      assert.equal(actor,'demo');
      assert.equal(slug,'mitra');
      if(op==='request'){
        if(channel==='telegram') assert.equal(chat,'12345678');
        channels[channel].pending=true;
      } else if(op==='verify'){
        assert.equal(code,'123456');
        Object.assign(channels[channel],{pending:false,verified:true,outcome:'sent',lastAt:now});
      } else if(op==='disconnect') channels[channel].verified=false;
      return json({channels});
    }
    if(url.pathname==='/voice-api/api/local-org/quota')return json({quota});
    if(url.pathname==='/voice-api/api/auth/session') return json({success:true,code:'SESSION_VALID',
       user:{user_id:'demo',username:'demo'},access:{groups:[],menus:['user_management','group_management','data_studio','my_account','dashboard_folder'].map(route_key=>({route_key}))}});
    if(url.pathname==='/voice-api/api/studio/saas-admin'){
      if(url.searchParams.has('reviewers')){
        if(req.method()==='GET')return json({people});
        const {action,name,email,reason,confirmed,company,revision,person}=req.postDataJSON();
        assert.ok(reason&&confirmed);
        if(action==='create'){
          people.push({name,email,id:'qa',history:[],companies:[],revision:1,temporary:true});
          return json({people,selected:'qa',temporaryPassword:'DEMO-ONLY'});
        }
        const p=people[0];
        assert.equal(person,p.id);
        assert.equal(revision,p.revision++);
        const granting=action==='grant';
        organizations.find(o=>o.id===company).members+=granting?1:-1;
        p.companies=granting?[...p.companies,company]:p.companies.filter(id=>id!==company);
        p.history.unshift({op:action,changed_at:now,changed_by:'QA',note:reason,company});
        return json({people,selected:person});
      }
      if(url.search) return json({allowed:true});
      if(req.method()==='POST'){
        const update=req.postDataJSON();
        const org=organizations.find(o=>o.id===update.id);
        Object.assign(org,update,{revision:org.revision+1});
        org.history.push({...update,changed_at:now});
      }
      return json({organizations,sample,plans});
    }
    if(req.method()!=='GET'||url.pathname.startsWith('/voice-api/')) return json({});
    return route.continue();
  });
  await page.goto(base+'/?core_view=app',{waitUntil:'domcontentloaded'});
  await page.locator('.core-tour-skip').first().click({timeout:3500}).catch(()=>{});
  const tools=page.locator('.lobby-quick-tools');
  const more=tools.locator('.lobby-more-trigger');
  await tools.getByRole('button',{name:'SaaS Admin'}).waitFor();
  for(const [width,height] of [[1352,728],[390,844],[1440,840]]){
    await page.setViewportSize({width,height});
    await page.waitForTimeout(350);
    const fits=await tools.evaluate(el=>{
      const items=[...el.children].map(x=>x.getBoundingClientRect()).filter(r=>r.width);
      return items.every(r=>r.left>=0 && r.right<=window.innerWidth+1 && Math.abs(r.top+r.height/2-items[0].top-items[0].height/2)<3)
        && el.scrollWidth<=el.clientWidth+1;
    });
    assert.ok(fits,'Lobby header at '+width);
    if(process.env.CA_ADMIN_SCREENSHOT) await page.screenshot({path:'/tmp/ca-tools-'+width+'.png'});
    await more.click();
    await tools.locator('[data-action=logout]').waitFor();
    assert.ok(await tools.locator('.lobby-more-panel').evaluate(el=>{
      const r=el.getBoundingClientRect();
      return r.left>=0 && r.right<=innerWidth+1 && r.bottom<=innerHeight+1;
    }),'Lobby More at '+width);
    if(process.env.CA_ADMIN_SCREENSHOT) await page.screenshot({path:'/tmp/ca-more-'+width+'.png'});
    await page.keyboard.press('Escape');
    await tools.locator('.lobby-more-panel').waitFor({state:'detached'});
  }
  console.log('PASS single row Lobby toolbar and More on desktop and mobile');
  await page.getByRole('button',{name:'SaaS Admin'}).click();
  await page.waitForSelector('.sa-console dl');
  const check=async(width,height)=>{
    await page.setViewportSize({width,height});
    await page.waitForTimeout(400);
    const rect=await page.locator('.sa-folder .lobby-folder-content').evaluate(el=>[el.clientWidth,el.scrollWidth,el.clientHeight,el.scrollHeight]);
    console.log(width,rect);
    assert(rect[1]<=rect[0]+1);
    if(process.env.CA_ADMIN_SCREENSHOT) await page.screenshot({path:'/tmp/ca-admin-'+width+'.png'});
  };
  await check(1440,840);
  await page.getByRole('button',{name:'Internal admins',exact:true}).click();
  const review=page.locator('.sa-review');
  const primary=page.locator('.ca-dialog-primary');
  await review.getByRole('button',{name:'Create internal admin'}).click();
  await review.locator('[name=name]').fill('Rani QA');
  await review.locator('[name=email]').fill('rani@example.org');
  const reason=review.locator('input[placeholder*="IT-123"]');
  await reason.fill('QA staff');
  await review.locator('form .sa-save').click();
  await primary.click();
  await page.getByText(/DEMO-ONLY/).waitFor();
  await primary.click();
  await review.getByText('0 PT active').waitFor();
  const row=review.locator('.sa-review-list .sa-row').filter({hasText:'Nusantara'});
  assert.ok(await row.locator('button').isDisabled());
  await reason.fill('PT approval 123');
  await row.locator('button').click();
  await page.keyboard.press('Escape');
  assert.equal(people[0].revision,1);
  await row.locator('button').click();
  await primary.click();
  await review.getByText('1 PT active').waitFor();
  await review.locator('summary').click();
  await review.locator('details').getByText(/PT approval 123/).waitFor();
  for(const width of [1440,390]){
    await page.setViewportSize({width,height:840});
    await review.scrollIntoViewIfNeeded();
    assert.ok(await review.evaluate(el=>el.scrollWidth<=el.clientWidth+1));
    if(process.env.CA_ADMIN_SCREENSHOT) await page.screenshot({path:'/tmp/ca-review-'+width+'.png'});
  }
  await reason.fill('Review complete');
  await row.getByRole('button',{name:'Revoke access'}).click();
  await primary.click();
  await review.getByText('0 PT active').waitFor();
  await page.setViewportSize({width:1440,height:840});
  await page.locator('.sa-console nav button').first().click();
  console.log('PASS internal admin creation, cancellation, grant, history, revoke and responsive layout');
  await page.locator('.sa-notice').click();
  assert.equal(await page.locator('button.sa-grid').count(),2);
  await page.locator('.sa-tools select').selectOption('all');
  await page.locator('.sa-tools input').fill('Sentosa');
  assert.equal(await page.locator('button.sa-grid').count(),1);
  await page.locator('button.sa-grid').click();
  await page.locator('.sa-views button').last().click();
  await page.locator('.sa-console form select').selectOption('Team');
  await page.locator('.sa-console form input').first().fill('40');
  await page.locator('.sa-tools input').fill('');
  await page.locator('button.sa-grid').filter({hasText:'Nusantara'}).click();
  const confirmation=page.getByRole('alertdialog');
  await confirmation.waitFor();
  await page.keyboard.press('Escape');
  await confirmation.waitFor({state:'detached'});
  assert.equal(await page.locator('.sa-console form input').first().inputValue(),'40');
  await page.locator('.sa-save').click();
  await page.locator('.sa-console form [role=status]').waitFor();
  assert.equal(organizations[2].seats,40);
  assert.equal(organizations[0].seats,5);
  await page.locator('.sa-tools input').fill('');
  await page.locator('.sa-tools select').selectOption('errors');
  assert.equal(await page.locator('button.sa-grid').count(),2);
  await page.locator('.sa-tools select').selectOption('all');
  await check(1024,720);
  await check(390,844);
  await page.setViewportSize({width:1440,height:840});
  await page.goto(base+'/?core_view=organization',{waitUntil:'domcontentloaded'});
  const bell=page.locator('.org-quota-bell');
  await bell.waitFor();
  assert.equal(await bell.getAttribute('data-level'),'warn');
  await bell.click();
  await page.locator('.org-quota-meter').first().waitFor();
  await page.locator('[data-channel=email]').waitFor();
  for(const channel of ['email','telegram']){
    const form=page.locator('[data-channel='+channel+']');
    if(channel==='telegram') await form.locator('input').fill('12345678');
    await form.locator('button[type=submit]').click();
    await form.locator('input[autocomplete=one-time-code]').fill('123456');
    await form.locator('button[type=submit]').click();
    await form.locator('header b').waitFor();
    assert.ok(await form.locator('small').last().innerText());
  }
  console.log('PASS email and Telegram setup');
  await page.setViewportSize({width:390,height:844});
  await page.locator('.org-channels').scrollIntoViewIfNeeded();
  assert.ok(await page.locator('.org-channels').evaluate(el=>el.scrollWidth<=el.clientWidth+1));
  await page.setViewportSize({width:1440,height:840});
  await page.locator('[data-channel=telegram] button').click();
  await page.locator('[data-channel=telegram] input').waitFor();
  assert.equal(await page.locator('.org-quota-meter[data-level=warn]').count(),2);
  if(process.env.CA_ADMIN_SCREENSHOT) await page.screenshot({path:'/tmp/ca-admin-org.png'});
  for(const [members,bytes,level] of [[5,0,'full'],[1,10*1024**3,'full'],[1,1024,'ok']]){
    quota={...quota,members,bytes};
    await page.evaluate(()=>document.dispatchEvent(new Event('visibilitychange')));
    await page.waitForSelector('.org-quota-meter:nth-of-type(1) b');
    await page.waitForFunction(value=>document.querySelector('.org-quota-meter b')?.textContent.startsWith(value+' /'),members);
    await page.waitForSelector('.org-quota-bell[data-level='+level+']',{state:'attached'});
    assert.equal(await bell.getAttribute('data-level'),level);
  }
  console.log('PASS 80%, full and recovered quota notifications');
  console.log('PASS Lobby, layout, search, selection, plan and quota form');
 } finally {await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
