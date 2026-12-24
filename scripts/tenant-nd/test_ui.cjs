const {chromium}=require('playwright-core');
const assert=require('node:assert/strict');
const base='http://127.0.0.1:18094';
(async()=>{
  const browser=await chromium.launch({channel:'chrome',headless:true});
  try {
    const page=await browser.newPage({viewport:{width:1352,height:728},reducedMotion:'reduce',serviceWorkers:'block'});
    page.setDefaultTimeout(12000);
    await page.route('**/*',route=>new URL(route.request().url()).origin===base?route.continue():route.abort());
    page.on('pageerror',err=>console.error('UI',err.message.slice(0,120)));
    const leaks=[];
    page.on('request',req=>{
      const path=new URL(req.url()).pathname;
      if(page.url().includes('core_view=organization') && path.startsWith('/voice-api/') && !path.startsWith('/voice-api/api/nd/'))leaks.push(path);
    });
    const go=async()=>{await page.goto(base+'/?core_view=app',{waitUntil:'domcontentloaded'});
      await page.locator('.core-tour-skip').first().click({timeout:1800}).catch(()=>{});
      await page.locator('.lobby-quick-tools').waitFor();};
    const session=async letter=>page.context().addCookies([{name:'core_session',value:'pg.'+letter.repeat(64),url:base,httpOnly:true}]);
    const admin=page.getByRole('button',{name:'SaaS Admin'});
    await session('c');
    await go();
    await page.waitForTimeout(400);
    assert.equal(await admin.count(),0);
    await session('a');
    await go();
    await admin.click();
    await page.getByText('PT Nitrasanata Dharma Tbk',{exact:true}).first().waitFor();
    const features=page.locator('.sa-features');
    const guests=features.getByLabel('External Guests');
    assert(await guests.isChecked());
    await guests.uncheck();
    await features.getByRole('button').click();
    await page.locator('dialog.ca-core-dialog').waitFor();
    await page.keyboard.press('Escape');
    await guests.check();
    if(process.env.CA_TRIAL_SCREENSHOTS)await page.screenshot({path:'.release-backups/tenant-nd/features.png'});
    await page.getByRole('button',{name:/Open organization|Masuk organisasi/}).click();
    const picker=page.locator('select[data-org=active]');
    await picker.waitFor();
    assert.equal(await picker.inputValue(),'nitrasanata-dharma');
    assert.equal(await admin.count(),0);
    await page.getByText(/^(Users|Pengguna)$/).first().waitFor();
    await page.getByText(/^Data Studio$/).first().waitFor();
    await page.locator('[data-panel=account]').waitFor();
    await page.locator('[data-panel=workspace]').click();
    await page.locator('.task-hub nav button').filter({hasText:'Presentation Designer'}).click();
    await page.locator('.task-hub nav button[aria-pressed=true]').filter({hasText:'Presentation Designer'}).waitFor();
    await page.locator('.pd-catalog .pd-primary').click();
    await page.getByLabel('Nama presentasi').fill('Demo PT '+Date.now());
    await page.locator('.pd-pages .pd-wide').click();
    const saving=page.waitForResponse(r=>r.request().method()==='POST'&&r.url().endsWith('/enterprise-architecture/presentations'));
    await page.locator('.pd-editor .pd-top button').filter({hasText:'Simpan'}).click();
    assert.equal((await saving).status(),200);
    await page.getByText('Tersimpan · v1',{exact:true}).waitFor();
    await page.locator('.pd-thumb').first().click();
    await page.locator('.pd-editor .pd-top .pd-primary').click();
    await page.locator('.pd-show .pd-foot').getByText(/1 \/ 2/).waitFor();
    await page.keyboard.press('ArrowRight');
    await page.locator('.pd-show .pd-foot').getByText(/2 \/ 2/).waitFor();
    await page.keyboard.press('Escape');
    await page.locator('.pd-show').waitFor({state:'detached'});
    await page.locator('.task-hub-folder .studio-window-close:visible').first().click();
    console.log('PASS PT Workspace, tasks and Presentation Designer');

    await page.emulateMedia({reducedMotion:'no-preference'});
    await page.locator('[data-panel="Data Studio"]').click();
    await page.locator('[data-studio-transition=prepare]').waitFor({state:'attached'});
    await page.locator('[data-studio-transition=intro]').waitFor({state:'attached'});
    await page.locator('.lobby-command-workspace').waitFor({state:'detached'});
    await page.locator('[data-action=studio-exit]').click();
    await page.locator('[data-studio-transition=travel]').waitFor({state:'attached'});
    await page.locator('[data-studio-transition=handoff]').waitFor({state:'attached'});
    await page.locator('[data-action=studio-exit]').waitFor({state:'detached'});
    await page.emulateMedia({reducedMotion:'reduce'});
    await page.locator('[data-panel="Data Studio"]').click();
    await page.locator('[data-action=studio-exit]').waitFor();
    assert.equal(await page.locator('[data-studio-transition]').count(),0);
    await page.locator('[data-action=studio-exit]').click();
    await picker.waitFor();
    console.log('PASS shared Lobby ↔ Studio travel and reduced motion');
    await page.emulateMedia({reducedMotion:'no-preference'});
    await page.locator('[data-panel=architecture]').click();
    await page.locator('.ea-shell[data-preparing]').waitFor({state:'attached'});
    await page.locator('.ea-shell:not([data-preparing]) .ea-atlas').waitFor();
    await page.locator('.lobby-command-workspace').waitFor({state:'detached'});
    assert.match(await page.locator('.ea-organization').innerText(),/Nitrasanata Dharma/i);
    for(const node of ['renstra','annual','kpi','project-management']){
      assert(await page.locator('[data-ea-node="'+node+'"]').isEnabled());
    }
    await page.locator('.ea-shell:not([data-intro])').waitFor();
    for (const selector of ['.ea-intro h1','.ea-next h2']) {
      assert(await page.locator(selector).evaluate(el=>getComputedStyle(el).color===getComputedStyle(el.closest('.ea-shell')).color),selector+' theme');
    }
    if(process.env.CA_TRIAL_SCREENSHOTS)await page.screenshot({path:'.release-backups/tenant-nd/architecture.png'});
    await page.locator('[data-ea-node=renstra]').click();
    await page.locator('.ea-renstra-objectives .ea-primary').click();
    await page.locator('.ea-shell dialog[open]').first().waitFor();
    await page.locator('.ea-renstra-dialog .ea-folder-close').click();
    await page.locator('.ea-lobby-exit').click();
    await page.locator('.ea-shell').waitFor({state:'detached'});
    await page.emulateMedia({reducedMotion:'reduce'});
    console.log('PASS shared architecture animation, atlas, Renstra editor and PT exit');
    await page.locator('[data-panel=Dashboards]').click();
    await page.locator('.datasets-catalog-name strong').filter({hasText:/Usage Dashboard|Dashboard Pemakaian/}).dblclick();
    await page.locator('.pt-usage-stats').waitFor();
    assert.equal(await page.locator('.pt-bars > div').count(),7);
    await page.locator('.pt-usage-grid button').last().click();
    assert.equal(await page.locator('.pt-bars > div').count(),30);
    for(const width of [1352,390]){
      await page.setViewportSize({width,height:820});
      await page.waitForTimeout(380);
      assert(await page.locator('.pt-usage').evaluate(el=>el.scrollWidth<=el.clientWidth+1&&el.getBoundingClientRect().right<=innerWidth+1));
      assert(await page.locator('.pt-bars span').first().evaluate(el=>el.getBoundingClientRect().height<22));
      if(process.env.CA_TRIAL_SCREENSHOTS)await page.screenshot({path:'.release-backups/tenant-nd/usage-'+width+'.png'});
    }
    await page.locator('.lobby-folder-workspace .studio-window-close:visible').first().click();
    await page.locator('.pt-usage').waitFor({state:'detached'});
    await picker.selectOption(':manage');
    await page.locator('button.ol-line').filter({hasText:/Usage Dashboard|Dashboard Pemakaian/}).click();
    await page.locator('.pt-usage-stats').waitFor();
    await page.locator('.lobby-folder-workspace .studio-window-close:visible').first().click();
    await page.locator('.pt-usage').waitFor({state:'detached'});
    console.log('PASS standard usage dashboard from Dashboards and My organization, 7/30 days, desktop/mobile');
    for(const width of [1352,390]){
      await page.setViewportSize({width,height:820});
      await page.waitForTimeout(350);
      assert(await picker.evaluate(el=>el.getBoundingClientRect().right<=innerWidth+1));
    }
    await picker.selectOption(':native');
    await admin.waitFor();
    assert.equal(new URL(page.url()).searchParams.get('core_view'),'app');
    assert.deepEqual(leaks,[]);
    console.log('PASS Lobby → SaaS Admin → PT → Lobby, unauthorized admin hidden, no native API fallback');
    await page.context().clearCookies();
    await page.goto(base+'/?core_view=login&mode=manual&tenant=nitrasanata-dharma');
    await page.locator('input[name=username]').waitFor();
    await page.getByText('PT Nitrasanata Dharma Tbk',{exact:true}).first().waitFor();
    console.log('PASS PT member login on native manual form');
  } finally {await browser.close()}
})().catch(err=>{console.error(err);process.exitCode=1});

