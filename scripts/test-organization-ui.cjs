// Test the built dashboard against simulated sessions. No backend or user profile.
const {chromium}=require('playwright-core');
const assert=require('node:assert/strict');
const path=require('node:path');
const fs=require('node:fs');
const base='http://localhost:8080';
const root=path.resolve(process.argv[2]);
(async()=>{
  const browser=await chromium.launch({channel:'chrome',headless:true});
  try {
    for (const allowed of [true,false]) {
      const page=await browser.newPage({viewport:{width:1352,height:728},reducedMotion:'reduce',serviceWorkers:'block'});
      page.setDefaultTimeout(11000);
      let checked=false;
      await page.route('**/*',route=>{
        const req=route.request(), u=new URL(req.url());
        if(u.origin!==base)return route.abort();
        const json=data=>route.fulfill({json:data});
        if(u.pathname==='/voice-api/api/auth/session')return json({success:true,code:'SESSION_VALID',
          user:{user_id:'demo',username:'demo'},access:{groups:[],menus:['user_management','group_management','data_studio','my_account','dashboard_folder'].map(route_key=>({route_key}))}});
        if(u.pathname==='/voice-api/api/studio/saas-admin'){
          if(u.searchParams.has('access')){checked=true;return json({allowed});}
          assert(allowed);
          return json({organizations:[{name:'PT Nitrasanata Dharma Tbk',admin:'demo',domain:'jec.co.id',slug:'nitrasanata-dharma',created:'2026-12-22'}]});
        }
        if(req.method()!=='GET'||u.pathname.startsWith('/voice-api/'))return json({});
        const file=path.join(root,u.pathname==='/'?'index.html':u.pathname);
        return file.startsWith(root+path.sep)&&fs.existsSync(file)&&fs.statSync(file).isFile()?route.fulfill({path:file}):route.abort();
      });
      await page.goto(base+'/?core_view=app',{waitUntil:'domcontentloaded'});
      await page.locator('.core-tour-skip').first().click({timeout:3000}).catch(()=>{});
      const tools=page.locator('.lobby-quick-tools');
      await tools.waitFor();
      const button=tools.getByRole('button',{name:'SaaS Admin'});
      if(allowed){
        await button.click();
        await page.getByText('PT Nitrasanata Dharma Tbk').waitFor();
        for(const width of [1352,390]){
          await page.setViewportSize({width,height:820});
          await page.waitForTimeout(300);
          assert(await page.locator('.sa-console').evaluate(el=>el.scrollWidth<=el.clientWidth+1));
        }
      } else {
        await page.waitForTimeout(500);
        assert.equal(await button.count(),0);
      }
      assert(checked);
      await page.close();
    }
    console.log('PASS restricted Lobby, organization folder, desktop and mobile');
  } finally {await browser.close();}
})().catch(err=>{console.error(err);process.exitCode=1;});
