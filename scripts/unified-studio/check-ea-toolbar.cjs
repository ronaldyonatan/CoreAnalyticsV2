// Real dashboard assets on localhost. Never use a real user or backend here.
const {chromium}=require('playwright-core');
const assert=require('node:assert/strict');
const path=require('node:path');
const base='http://localhost:8080';

async function checkDaylight(page,theme){
  const lyra=Boolean(process.env.CA_LYRA_ONLY);
  const scene=lyra?'lyra':'aureum';
  const themeId=lyra?'lyra-dawn':'aureum-eclipse';
  const themeName=lyra?'Lyra Dawn':'Helios Crown';
  await page.emulateMedia({colorScheme:'dark'});
  await theme.click();
  await page.getByRole('menuitemradio').filter({hasText:themeName}).click();
  await page.locator(`html[data-theme="${themeId}"] .ea-theme-orb .${scene}-core canvas`).waitFor();
  if(lyra)assert.equal(await page.locator('.ea-ring:visible').count(),0);
  await page.mouse.move(0,0);
  const capture=async name=>{
    if(process.env.CA_SCREEN_DIR)await page.screenshot({path:path.join(process.env.CA_SCREEN_DIR,'ea-'+name+'.png')});
  };
  const colors=async()=>page.locator('.ea-intro h1, .ea-next h2, .ea-summary dd').evaluateAll(nodes=>
    nodes.map(node=>getComputedStyle(node).color));
  const ink=await page.locator('.ea-shell').evaluate(node=>getComputedStyle(node).color);
  assert.equal(ink,lyra?'rgb(44, 27, 60)':'rgb(17, 41, 66)');
  if(lyra){
    const planet = await page.locator('.ea-theme-orb .lyra-core canvas').boundingBox();
    const annual = await page.locator('.ea-node.is-central svg').boundingBox();
    assert.ok(planet.y + planet.height * .774 < annual.y, 'The planet must clear Annual RKAT even at dawn');
  }
  await capture(scene);
  assert.equal(await page.locator('.ea-node:enabled').count(),4);
  assert.equal(await page.locator('.ea-node:disabled').count(),3);
  for(const [state,border] of [['enabled','solid'],['disabled','dashed']]){
    const icons=page.locator(`.ea-node:${state} svg`);
    assert.ok(await icons.evaluateAll((nodes,style)=>nodes.every(n=>getComputedStyle(n).borderStyle===style),border));
  }
  for(const scheme of ['dark','light']){
    await page.emulateMedia({colorScheme:scheme});
    assert.deepEqual(await colors(),Array(6).fill(ink),`EA headings must use ${themeName} ink in ${scheme} mode`);
  }
  const active=page.locator('.ea-node[data-ea-node="renstra"]');
  await active.focus();
  await page.keyboard.press('Tab');
  assert.ok(await page.locator('.ea-node[data-ea-node="kpi"]').evaluate(n=>n.matches(':focus-visible')));
  await page.locator('.ea-node:focus').evaluate(n=>n.blur());
  await page.setViewportSize({width:390,height:844});
  await capture(scene+'-mobile');
  await page.locator('.ea-main').evaluate(main=>main.scrollTop=main.scrollHeight);
  const button=await page.locator('.ea-next button').boundingBox();
  const badge=await page.locator('.ds-release-badge--workspace').boundingBox();
  assert.ok(button.y+button.height<=badge.y,'Plan button should clear the version badge on mobile');
  await capture(scene+'-summary');
  await page.setViewportSize({width:1570,height:850});
  await page.locator('.ea-next button').click();
  const planTitle=page.locator('.ea-workspace-heading h1');
  await planTitle.waitFor();
  assert.equal(await planTitle.evaluate(node=>getComputedStyle(node).color),ink);
  await capture(scene+'-plan');
  await page.locator('.ea-period-head .ea-primary').first().click();
  const editor=page.locator('.ea-renstra-dialog[open]');
  await editor.waitFor();
  const shade=await editor.evaluate(el=>getComputedStyle(el,'::backdrop').backgroundColor);
  assert.equal(shade,lyra?'rgba(36, 16, 46, 0.43)':'rgba(44, 33, 21, 0.42)');
  await capture(scene+'-dialog');
  await editor.getByRole('button',{name:'Cancel'}).click();
  await editor.waitFor({state:'hidden'});
  await page.locator('.ea-workspace-heading .ea-atlas-link').click();
  await active.waitFor();
  console.log('PASS EA',themeName,'headings, active and disabled nodes, keyboard focus and strategic plan');
}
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
        access:{groups:[],menus:['my_account','enterprise_architecture','ea_renstra','ea_annual','ea_kpi','ea_project_management'].map(route_key=>({route_key}))}});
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
    await checkDaylight(page,theme);
    const stars=page.locator('.lyra-constellation');
    if(process.env.CA_LYRA_ONLY)await page.emulateMedia({reducedMotion:'no-preference'});
    await toolbar.getByRole('button',{name:'Pause animation'}).click();
    let still;
    if(process.env.CA_LYRA_ONLY){
      await page.locator('.core-shared-universe-atmosphere[data-paused]').waitFor();
      still=await stars.evaluate(c=>c.toDataURL());
      await page.waitForTimeout(240);
      assert.equal(await stars.evaluate((c,frame)=>c.toDataURL()===frame,still),true,'Lyra must stop with the sky');
    }
    await toolbar.getByRole('button',{name:'Resume animation'}).click();
    if(process.env.CA_LYRA_ONLY){
      await page.waitForFunction(frame=>document.querySelector('.lyra-constellation').toDataURL()!==frame,still);
      await page.emulateMedia({reducedMotion:'reduce'});
      console.log('PASS EA Lyra constellation pause and resume');
    }
    await toolbar.getByRole('button',{name:'Fullscreen',exact:true}).click();
    await toolbar.getByRole('button',{name:'Exit fullscreen'}).click();
    await toolbar.locator('select').selectOption({index:1});
    assert.equal(await toolbar.locator('select').inputValue(),'2028');
    await toolbar.getByRole('button',{name:'Back to Lobby'}).click();
    await page.locator('.lobby-more-trigger').waitFor();
    console.log('PASS EA toolbar, theme, animation, fullscreen, year and exit');
  } finally {await browser.close()}
})().catch(e=>{console.error(e);process.exitCode=1});
