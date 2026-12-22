// Exercise the local bundle with simulated sessions, no API or microphone access.
const {chromium}=require('playwright-core');
const assert=require('node:assert/strict');
const base='http://localhost:8080';
const version=require('../../voice-dashboard/package.json').version;
(async()=>{
  const browser=await chromium.launch({channel:'chrome',headless:true});
  try{
    for(const [view,theme,width,height,language] of [
      ['login','cosmic-black',1352,728,'en'],['login','quartz',390,660,'id'],
      ['app','solaris',1440,900,'id'],['app','cosmic-black',320,568,'en']
    ]){
      const page=await browser.newPage({viewport:{width,height},serviceWorkers:'block',reducedMotion:width<600?'reduce':'no-preference'});
      page.setDefaultTimeout(12000);
      const errors=[];
      page.on('pageerror',error=>errors.push(error.message));
      await page.addInitScript(({theme,language})=>{
        for(const key of ['core_login_onboarding_v1','core_postlogin_onboarding_v1_demo','core_studio_onboarding_v1_demo'])localStorage.setItem(key,'done');
        localStorage.setItem('coreanalytics-theme',theme);
        localStorage.setItem('core_spotlight_language_v2',language);
        window.SpeechRecognition=window.webkitSpeechRecognition=class{start(){}abort(){}stop(){}};
        if(navigator.mediaDevices)navigator.mediaDevices.getUserMedia=()=>Promise.reject(Error('QA'));
      },{theme,language});
      await page.route('**/*',route=>{
        const req=route.request(),url=new URL(req.url());
        if(url.origin!==base)return route.abort();
        if(view==='app'&&url.pathname==='/voice-api/api/auth/session')return route.fulfill({json:{
          success:true,code:'SESSION_VALID',user:{user_id:'demo',username:'demo'},
          access:{groups:[],menus:[{route_key:'data_studio'},{route_key:'my_account'}]}}});
        if(req.method()!=='GET'||url.pathname.startsWith('/voice-api/'))return route.fulfill({json:{}});
        return route.continue();
      });
      await page.goto(base+'/?core_view='+view+(view==='login'?'&mode=manual':''),{waitUntil:'domcontentloaded'});
      const badge=page.locator('.ds-release-badge:visible');
      const dialog=page.locator('.ds-release-dialog[open]');
      const open=async()=>{
        await badge.click();
        await dialog.waitFor();
        await dialog.evaluate(d=>Promise.all(d.getAnimations().map(a=>a.finished)));
        assert.equal(await dialog.locator('.ds-release-tab-version').innerText(),'v'+version);
        assert.ok(await dialog.evaluate(d=>{
          const r=d.getBoundingClientRect(),tab=d.querySelector('header').getBoundingClientRect();
          const content=d.querySelector('article');
          return d.matches(':modal')&&d.contains(document.activeElement)&&getComputedStyle(d).clipPath.startsWith('polygon(')
            &&tab.width<r.width&&tab.height===36&&r.x>=0&&r.y>=0&&r.bottom<=innerHeight+1&&r.right<=innerWidth+1
            &&content.scrollWidth<=content.clientWidth+1&&content.scrollTop===0;
        }));
      };
      await open();
      if(process.env.CA_SCREEN)await page.screenshot({path:'/tmp/ca-release-'+width+'.png'});
      await dialog.locator('.ds-release-load-more:visible').click();
      const archive=await dialog.locator('option').nth(10).getAttribute('value');
      if(width<=640)await dialog.locator('select').selectOption(archive);
      else await dialog.locator('[data-release-version]').nth(10).click();
      await dialog.locator('[data-release-active="'+archive+'"]').waitFor();
      assert.equal(await dialog.locator('.ds-release-tab-version').innerText(),'v'+archive);
      await dialog.locator('summary').click();
      await page.keyboard.press('Escape');
      await dialog.waitFor({state:'detached'});
      assert.ok(await badge.evaluate(el=>el===document.activeElement));
      await open();
      await dialog.locator('.ds-release-close').click();
      await dialog.waitFor({state:'detached'});
      if(view==='app'&&width>640){
        await page.locator('.lobby-node--studio').click();
        await page.waitForSelector('.studio-universe-workspace:not([data-studio-transition])');
        await open();
        await page.mouse.click(2,2);
        await dialog.waitFor({state:'detached'});
        console.log('PASS Studio and outside click');
      }
      assert.deepEqual(errors,[]);
      console.log('PASS',view,theme,width,language,'folder, history, keyboard focus, close and reopen');
      await page.close();
    }
  }finally{await browser.close()}
})().catch(e=>{console.error(e);process.exitCode=1});
