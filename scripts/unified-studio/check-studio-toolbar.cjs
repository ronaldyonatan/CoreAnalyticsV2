// Smoke test the local bundle without accounts, microphone access or API writes.
const {chromium}=require('playwright-core');
const assert=require('node:assert/strict');
const base='http://localhost:8080';
const userId='11111111-1111-4111-8111-111111111111';
const photo=require('node:fs').readFileSync(require('node:path').join(__dirname,'../../voice-dashboard/img/logo.png'),'base64');
const routes=['user_management','group_management','data_studio','dashboard_folder','my_account',
  'studio_datasets','studio_charts','studio_pipelines','studio_designer','studio_scheduler','studio_forensics'];
(async()=>{
  const browser=await chromium.launch({channel:'chrome',headless:true});
  try {
    const page=await browser.newPage({viewport:{width:1826,height:893},reducedMotion:'reduce',serviceWorkers:'block'});
    page.setDefaultTimeout(10000);
    const errors=[];
    page.on('pageerror',error=>errors.push(error.message));
    await page.addInitScript(userId=>{
      localStorage.setItem('core_postlogin_onboarding_v1_'+userId,'done');
      localStorage.setItem('core_studio_onboarding_v1_'+userId,'done');
      localStorage.setItem('coreanalytics-theme','solaris');
      window.SpeechRecognition=window.webkitSpeechRecognition=class {
        start(){window.qaRecognition=this;}
        abort(){}
      };
    },userId);
    await page.route('**/*',route=>{
      const req=route.request(),url=new URL(req.url());
      if(url.origin!==base)return route.abort();
      if(url.pathname==='/voice-api/api/studio/notifications')return route.fulfill({json:{
        success:true,data:{items:[{key:'demo',name:'Demo',datasetId:'qa',category:'health',kind:'failed',time:new Date().toISOString()}],
          resolved:[],admin:false,telegram:{},asOf:Date.now(),card:{state:'fail',count:1,unavailable:false,rows:[]}}}});
      if(url.pathname==='/voice-api/api/user-appearance/'+userId)
        return route.fulfill({json:{success:true,data:{image:photo,color:'#113952'}}});
      if(url.pathname==='/voice-api/api/auth/session')return route.fulfill({json:{
        success:true,code:'SESSION_VALID',user:{user_id:userId,username:'demo',display_name:'Rani Wijaya'},
        access:{groups:[],menus:routes.map(route_key=>({route_key}))}}});
      if(url.pathname==='/voice-api/api/studio/native-connections')return route.fulfill({json:{
        success:true,data:[{connection_id:'test-query',connector_type:'sqlserver',connection_name:'SQL Demo',
          database_name:'Demo',is_active:true,effective_role:'OWNER',sql_query_enabled:false}]}});
      if(url.pathname.endsWith('/test-query/sql-query-preview'))return route.fulfill({status:400,
        json:{success:false,code:'QUERY_SQL_PERMISSION_DENIED'}});
      if(url.pathname.startsWith('/voice-api/api/studio/'))return route.fulfill({json:{success:true,data:[]}});
      if(req.method()!=='GET'||url.pathname.startsWith('/voice-api/'))return route.fulfill({json:{}});
      return route.continue();
    });
    await page.goto(base+'/?core_view=app',{waitUntil:'domcontentloaded'});
    const header=page.locator('.studio-workspace-header');
    const lobby=page.locator('.lobby-command-tools');
    const measure=root=>root.evaluate(el=>['[data-action=studio-exit]','.ca-alert-bell','.voice-header-toggle','.ds-theme-trigger','.lobby-more-trigger'].map(selector=>{
      const b=el.querySelector(selector).getBoundingClientRect();
      return [b.left,b.top,b.width,b.height].map(x=>Math.round(x*10)/10);
    }));
    await lobby.locator('.ca-alert-bell').waitFor();
    const checkProfile=async panel=>{
      assert.equal(await panel.locator('.workspace-profile strong').innerText(),'Rani Wijaya');
      await panel.locator('.workspace-profile img').evaluate(img=>img.decode());
      assert.ok(await panel.evaluate(el=>el.scrollWidth<=el.clientWidth+1));
    };
    await lobby.locator('.lobby-more-trigger').click();
    await checkProfile(lobby.locator('#lobby-more-panel'));
    if(process.env.CA_SCREEN)await page.screenshot({path:'/tmp/ca-profile-menu.png'});
    await page.keyboard.press('Escape');
    await lobby.getByRole('button',{name:'Organizations',exact:true}).click();
    const dialog=page.getByRole('alertdialog');
    await dialog.waitFor();
    assert.ok(await dialog.getByRole('button',{name:'Cancel'}).evaluate(el=>el===document.activeElement));
    if(process.env.CA_SCREEN)await page.screenshot({path:'/tmp/ca-profile-confirm.png'});
    await page.keyboard.press('Escape');
    await page.locator('.lobby-node--studio').click();
    await header.locator('.voice-header-toggle').waitFor();
    await page.waitForSelector('.studio-universe-workspace:not([data-studio-transition])');
    const mic=header.locator('.voice-header-toggle');
    const more=header.locator('.lobby-more-trigger');
    await header.locator('.ca-alert-badge').waitFor();
    await header.locator('.ca-alert-bell').click();
    await page.locator('dialog.ca-alert-modal[open] .ca-alert-tabs').waitFor();
    await page.keyboard.press('Escape');
    await page.locator('dialog.ca-alert-modal[open]').waitFor({state:'detached'});
    await header.locator('.ds-theme-trigger').click();
    await page.locator('.ds-theme-menu').waitFor();
    await page.keyboard.press('Escape');
    await page.locator('.ds-theme-menu').waitFor({state:'detached'});
    for(const [width,height] of [[1826,893],[1352,728],[390,844],[320,660]]){
      await page.setViewportSize({width,height});
      await page.waitForTimeout(250);
      if(await mic.getAttribute('aria-pressed')==='true')await mic.click();
      const initial=await measure(header);
      assert.ok(initial.every(([x,y,w,h],i)=>x>=0 && x+w<=width+1 && y>=0 && h>0 && Math.abs(y+h/2-initial[0][1]-initial[0][3]/2)<=1 && (i===0||x>=initial[i-1][0]+initial[i-1][2]-1)),JSON.stringify(initial));
      assert.equal(await header.locator('.ca-alert-bell svg').getAttribute('width'),'15');
      assert.equal(await mic.innerText(),'');
      await mic.click();
      await header.locator('.voice-header-cora-status').waitFor();
      assert.deepEqual(await measure(header),initial);
      await page.evaluate(()=>window.qaRecognition.onstart());
      await header.locator('.voice-header-toggle.is-active').waitFor();
      assert.deepEqual(await measure(header),initial);
      if(process.env.CA_SCREEN)await page.screenshot({path:'/tmp/ca-studio-tools-'+width+'.png'});
      await page.evaluate(()=>window.qaRecognition.onend());
      await header.locator('.voice-header-cora-status').waitFor();
      assert.deepEqual(await measure(header),initial);
      await mic.click();
      await more.click();
      const panel=header.locator('#studio-more-panel');
      await panel.waitFor();
      await panel.locator('select').selectOption(width===390?'id':'en');
      assert.equal(await panel.locator('.core-language-switcher select,.studio-guide-link,[data-action=studio-tour]').count(),3);
      assert.equal(await header.locator(':scope > [data-action=studio-exit]').count(),1);
      assert.equal(await panel.locator('[data-action=studio-exit]').count(),0);
      const back=header.locator(':scope > [data-action=studio-exit]');
      assert.equal(await back.locator('svg').count(),0);
      assert.equal(await back.innerText(),width===390?'Kembali ke Lobby':'Back to Lobby');
      assert.ok(await panel.evaluate(el=>el.offsetWidth<=230));
      await checkProfile(panel);
      assert.ok(await panel.evaluate(el=>{const r=el.getBoundingClientRect();return r.left>=0&&r.right<=innerWidth+1&&r.bottom<=innerHeight+1}));
      if(process.env.CA_SCREEN)await page.screenshot({path:'/tmp/ca-studio-menu-'+width+'.png'});
      await page.keyboard.press('Escape');
      await panel.waitFor({state:'detached'});
      console.log('PASS Studio',width,'voice off, starting, listening, reconnect and More',initial);
    }
    await header.locator('[data-action=studio-exit]').click();
    await lobby.locator('.voice-header-toggle').waitFor();
    console.log('PASS return to Lobby');
    await page.setViewportSize({width:1440,height:900});
    await page.locator('.lobby-node--studio').click();
    await page.waitForSelector('.studio-universe-workspace:not([data-studio-transition])');
    await page.locator('[data-tour=studio-datasets]').click();
    await page.locator('.datasets-catalog-create').click();
    await page.getByRole('combobox',{name:'Connection',exact:true}).click();
    await page.getByRole('option',{name:/SQL Demo/}).click();
    await page.getByRole('button',{name:'SQL Query',exact:true}).click();
    await page.locator('.cm-content').click();
    await page.keyboard.insertText('SELECT a.Code FROM dbo.A a LEFT JOIN dbo.B b ON a.Code = b.Code');
    await page.locator('.sql-workbench-run button').click();
    await page.locator('.sql-workbench-error').filter({hasText:/229.*SELECT/}).waitFor();
    await page.getByText(/Hanya preview/).first().waitFor();
    assert.ok(await page.locator('.datasets-create-save-dock button[type=submit]').isDisabled());
    if(process.env.CA_SCREEN)await page.screenshot({path:'/tmp/ca-query-permission.png'});
    assert.deepEqual(errors,[]);
    console.log('PASS SQL Server permission message and preview-only connection');
  } finally {await browser.close()}
})().catch(e=>{console.error(e);process.exitCode=1});
