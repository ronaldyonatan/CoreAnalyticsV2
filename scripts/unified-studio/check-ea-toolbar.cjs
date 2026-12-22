// Real dashboard assets on localhost. Never use a real user or backend here.
const {chromium}=require('playwright-core');
const assert=require('node:assert/strict');
const base='http://localhost:8080';
(async()=>{
  const browser=await chromium.launch({channel:'chrome',headless:true});
  try {
    const page=await browser.newPage({viewport:{width:1570,height:850},serviceWorkers:'block',reducedMotion:'reduce'});
    page.setDefaultTimeout(11000);
    await page.route('**/*',route=>{
      const req=route.request(),url=new URL(req.url());
      if(url.origin!==base)return route.abort();
      if(req.method()==='GET'&&!url.pathname.startsWith('/voice-api/'))return route.continue();
      const json=data=>route.fulfill({json:data});
      if(url.pathname.endsWith('/auth/session'))return json({success:true,code:'SESSION_VALID',user:{user_id:'classic',username:'qa'},
        access:{groups:[],menus:['my_account','enterprise_architecture','ea_renstra','ea_annual'].map(route_key=>({route_key}))}});
      if(url.pathname.endsWith('/enterprise-architecture/access'))return json({success:true});
      if(url.pathname.endsWith('/enterprise-architecture/workspace'))return json({state:null,revision:0,canEdit:true});
      return json({user:null});
    });
    await page.addInitScript(()=>{
      localStorage.setItem('core_spotlight_language_v2','en');
      localStorage.setItem('coreanalytics-theme','solaris');
    });
    await page.goto(base+'/?core_view=app',{waitUntil:'domcontentloaded'});
    await page.locator('.core-tour-skip').first().click({timeout:3200}).catch(()=>{});
    await page.locator('.lobby-node--enterprise-architecture').click();
    const toolbar=page.locator('.ea-toolbar');
    const theme=toolbar.locator('.ds-theme-trigger');
    await theme.waitFor();
    await page.locator('.ea-shell:not([data-preparing]) .ea-toolbar').waitFor();
    await page.waitForTimeout(1250);
    for(const width of [1570,1024,390,320]){
      await page.setViewportSize({width,height:850});
      const boxes=await toolbar.locator('select, button').evaluateAll(els=>els.map(el=>{
        const r=el.getBoundingClientRect();return [r.left,r.top,r.width,r.height,r.right,r.bottom].map(Math.round);
      }));
      console.log(width,JSON.stringify(boxes));
      assert.equal(boxes.length,5);
      assert(boxes.every(b=>b[0]>=0&&b[4]<=width));
      assert(boxes.slice(1,4).every(b=>Math.abs(b[2]-b[3])<2&&b[2]<=42));
      if(width>=1024)assert(Math.max(...boxes.map(b=>b[1]))-Math.min(...boxes.map(b=>b[1]))<=5);
      for(let i=1;i<boxes.length;i++)assert(boxes[i][0]>=boxes[i-1][4]||boxes[i][1]>=boxes[i-1][5]);
      if (process.env.CA_SCREEN)await toolbar.screenshot({path:'/tmp/toolbar-ea-'+width+'.png'});
    }
    await page.setViewportSize({width:1570,height:850});
    await theme.click();
    await page.getByRole('menuitemradio').first().waitFor();
    await page.keyboard.press('Escape');
    await toolbar.getByRole('button',{name:'Pause animation'}).click();
    await toolbar.getByRole('button',{name:'Resume animation'}).click();
    await toolbar.getByRole('button',{name:'Fullscreen',exact:true}).click();
    await toolbar.getByRole('button',{name:'Exit fullscreen'}).click();
    await toolbar.locator('select').selectOption({index:1});
    assert.equal(await toolbar.locator('select').inputValue(),'2028');
    await toolbar.getByRole('button',{name:'Back to Lobby'}).click();
    await page.locator('.lobby-more-trigger').waitFor();
    console.log('PASS EA toolbar, theme, animation, fullscreen, year and exit');
  } finally {await browser.close()}
})().catch(e=>{console.error(e);process.exitCode=1});
