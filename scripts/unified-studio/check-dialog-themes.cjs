// Run against the local Docker UI. Only front-end assets leave the test page.
// Accounts, permissions, data, and all form requests are simulated.
const {chromium}=require('playwright-core');
const assert=require('node:assert/strict');
const base='http://localhost:8080';
const id='11111111-1111-4111-8111-111111111111';
const routes=['user_management','group_management','data_studio','dashboard_folder','my_account','studio_connections','studio_datasets','studio_charts','studio_pipelines','studio_designer','studio_scheduler','studio_forensics','enterprise_architecture','ea_renstra','ea_annual','ea_kpi','ea_project_management'];
const users=['Alina R.', 'Bima P.', 'Chandra T.', 'Dian W.', 'Eka F.', 'Fajar S.', 'Gita A.', 'Hari D.', 'Intan N.', 'Johan K.', 'Kirana L.'].map((name,i)=>({
  user_id:id.slice(0,-3)+String(110+i), username:name.toLowerCase().split(' ')[0], display_name:name,
  is_active:i!==3&&i!==5, is_locked:false, failed_login_count:0, created_at:'2026-11-05T12:00:00Z', voice_enrolled:i>=7,voice_sample_count:i>=7?4:0,
}));
const groups=['Finance','Marketing','Data Studio','Operations'].map((name,i)=>({group_id:String(i),group_code:name.toUpperCase(),group_name:name,description:name+' team',member_count:i+1,created_at:'2026-11-05T12:00:00Z',is_active:i!==1}));
(async()=>{
  const browser=await chromium.launch({channel:'chrome',headless:true});
  try{
    const page=await browser.newPage({viewport:{width:1480,height:850},serviceWorkers:'block',reducedMotion:'reduce'});
    const errors=[];
    page.on('pageerror',e=>errors.push(e.message));
    page.setDefaultTimeout(12000);
    await page.route('**/*',route=>{
      const req=route.request(),url=new URL(req.url());
      if(url.origin!==base)return route.abort();
      if(req.method()==='GET'&&!url.pathname.startsWith('/voice-api/'))return route.continue();
      const json=data=>route.fulfill({json:data});
      const list=(items,summary)=>json({success:true,page:1,page_size:20,total_pages:1,total_items:items.length,items,summary});
      if(url.pathname.endsWith('/auth/session'))return json({success:true,code:'SESSION_VALID',user:{user_id:id,username:'demo',display_name:'Demo'},access:{groups:[],menus:routes.map(route_key=>({route_key}))}});
      if(url.pathname.endsWith('/management/users'))return list(users,{total_users:11,active_users:9,inactive_users:2,voice_enrolled:4});
      if(url.pathname.endsWith('/management/groups'))return list(groups,{total_groups:4,active_groups:3,inactive_groups:1});
      if(url.pathname.endsWith('/studio/notifications'))return json({success:true,data:{
        items:[],resolved:[],telegram:{},asOf:Date.now(),
        card:{state:'ok',count:0,unavailable:false,rows:['health','forensics'].map(topic=>({topic,total:1,complete:1,count:0,state:'ok'}))},
      }});
      if(url.pathname.endsWith('/connector-capabilities'))return json({success:true,data:{sqlserver:['test','sources']}});
      if(url.pathname.endsWith('/historical-validation/overview'))return json({success:true,data:{datasets:[],etl_outputs:[],dataset_count:0}});
      if(url.pathname.endsWith('/studio/native-connections'))return json({success:true,data:[
        {connection_id:id,connection_name:'Sample',database_name:'Reports',connection_type:'sqlserver',effective_role:'OWNER',is_active:true,sql_query_enabled:true},
      ]});
      if(url.pathname.endsWith('/menus'))return list(routes.map((name,i)=>({menu_id:String(i+10),menu_code:name.toUpperCase(),menu_name:name.replaceAll('_',' '),route_key:name,can_view:i%2===0})));
      if(url.pathname.endsWith('/enterprise-architecture/access'))return json({success:true});
      if(url.pathname.endsWith('/enterprise-architecture/workspace'))return json({state:null,revision:0,canEdit:true});
      return json({success:true,data:[],items:[],connections:[],datasets:[]});
    });
    const theme=process.env.CA_THEME||'lyra-dawn';
    assert.match(theme,/^[a-z0-9-]+$/);
    await page.addInitScript(({id,theme})=>{
      localStorage.setItem('core_spotlight_language_v2','en');
      localStorage.setItem('coreanalytics-theme',theme);
      localStorage.setItem('core_login_onboarding_v1','done');
      localStorage.setItem('core_postlogin_onboarding_v1_'+id,'done');
      localStorage.setItem('core_studio_onboarding_v1_'+id,'done');
      window.SpeechRecognition=window.webkitSpeechRecognition=class {start(){window.qaRecognition=this;} abort(){}};
    },{id,theme});
    const find=selector=>page.locator(selector).first();
    const click=selector=>find(selector).click();
    const folder='.studio-window:visible';
    const closeFolder=async()=>{
      await click(folder+' .studio-window-close');
      await find(folder).waitFor({state:'hidden'});
    };
    const capture=async (name,selector=folder,modal=false)=>{
      const surface=find(selector);
      await surface.waitFor();
      if(['users','phone','registration','account','ea','rkat','project'].includes(name)){
        const mic=surface.locator('.popup-mic button');
        await mic.locator('svg').waitFor();
        assert.equal(await mic.innerText(),'');
        assert.match(await mic.getAttribute('aria-label'),/^Voice commands (on|off)$/);
        assert.ok(await mic.evaluate(el=>{
          const rect=el.getBoundingClientRect();
          const close=el.closest('header').querySelector('.studio-window-close,.ea-folder-close');
          return rect.width>=24 && rect.width<=36 && rect.right<=close.getBoundingClientRect().left &&
            [...el.parentElement.querySelectorAll('[role=status],[role=alert]')].every(s=>s.offsetWidth<=1);
        }),theme+' '+name+' compact mic');
      }
      const state=await surface.evaluate((el,modal)=>{
        const rect=el.getBoundingClientRect();
        const css=getComputedStyle(el);
        const sample=document.createElement('span');
        sample.style.color='var(--core-text)';
        document.body.append(sample);
        const ink=getComputedStyle(sample).color;
        sample.remove();
        return {
          hasOrnament:css.backgroundImage.includes('data:image/svg+xml'),
          shade:modal?getComputedStyle(el,'::backdrop').backgroundColor:null,
          fits:rect.left>=-1&&rect.right<=innerWidth+1, color:css.color,ink,
        };
      },modal);
      if(process.env.CA_SCREEN_DIR){
        await page.mouse.move(1,1);
        await page.waitForTimeout(150);
        await page.screenshot({path:process.env.CA_SCREEN_DIR+'/'+theme+'-'+name+'.png'});
      }
      assert.ok(state.fits,theme+' '+name+' viewport');
      assert.ok(state.hasOrnament,theme+' '+name+' motif');
      assert.equal(state.color,state.ink,theme+' '+name+' theme text');
      if(modal)assert.notEqual(state.shade,'rgba(0, 0, 0, 0)',name+' dim');
      console.log('PASS',theme,name);
    };
    await page.goto(base+'/?core_view=app');
    await find('.lobby-command-tools').waitFor();
    assert.equal(await page.locator('html').getAttribute('data-theme'),theme);
    await click('.lobby-node--users');
    await find('.user-catalog-row').waitFor();
    await capture('users');
    const title=find(folder+' .studio-window-heading h2');
    const checkTitle=async()=>{
      await title.waitFor();
      assert.ok(await title.evaluate(el=>el.offsetWidth>=el.scrollWidth),theme+' Users title fits');
    };
    await checkTitle();
    await page.setViewportSize({width:390,height:844});
    await capture('phone');
    await checkTitle();
    const mic=find(folder+' .popup-mic button');
    const close=find(folder+' .studio-window-close');
    const before=await close.boundingBox();
    await mic.click();
    await find(folder+' .popup-mic button[aria-pressed=true]').waitFor();
    await page.evaluate(()=>window.qaRecognition.onstart());
    await find(folder+' .popup-mic button.is-active').waitFor();
    assert.deepEqual(await close.boundingBox(),before);
    await mic.press('Space');
    await find(folder+' .popup-mic button[aria-pressed=false]').waitFor();
    assert.deepEqual(await close.boundingBox(),before);
    await page.setViewportSize({width:1480,height:850});
    await click('.user-catalog-row button');
    await capture('user-drawer','.management-drawer');
    await click('.management-drawer [aria-label="Close user detail"]');
    await find(folder).getByRole('button',{name:/Tambah pengguna/i}).click();
    await find('.uvr-shell').waitFor();
    await capture('registration');
    await closeFolder();
    await click('.lobby-node--groups');
    await click('.group-catalog-row button');
    await find('.management-drawer').getByRole('button',{name:/Manage Access/i}).click();
    await click('.management-modal section button[aria-expanded=false]');
    await capture('access','.management-modal');
    await find('[aria-label="Find menus"]').fill('studio');
    await click('[aria-label="Close menu access"]');
    await find('.management-drawer').getByRole('button',{name:/edit group/i}).click();
    await capture('edit-group','.management-modal');
    await click(folder+' .studio-window-close');
    await capture('confirm','.ca-dialog-panel');
    await click('.ca-dialog-close');
    await find('.management-modal').waitFor();
    await find('.management-modal').getByRole('button',{name:/cancel/i}).click();
    await click('.management-drawer button');
    await closeFolder();
    await click('.lobby-node--account');
    await capture('account');
    await closeFolder();
    await click('.ca-alert-bell:visible');
    await capture('alerts','.ca-alert-modal[open]',true);
    await page.keyboard.press('Escape');
    await click('.ds-release-badge:visible');
    await capture('version','.ds-release-dialog[open]',true);
    await page.keyboard.press('Escape');
    await click('.lobby-node--workspace');
    await click(folder+' button:has-text("Presentation Designer")');
    await click('.pd-catalog-head .pd-primary');
    await click('.pd-editor button:has-text("Chart Library")');
    await find('.pd-picker').waitFor();
    await capture('presentation');
    await click('[aria-label="Tutup pilihan grafik"]');
    await click('[aria-label="Daftar presentasi"]');
    await click('.ca-dialog-primary');
    await find('.pd-catalog-head').waitFor();
    await closeFolder();
    await click('.lobby-node--enterprise-architecture');
    await find('.ea-shell:not([data-preparing]) .ea-toolbar').waitFor();
    await click('.ea-node[data-ea-node="renstra"]');
    await click('.ea-period-head .ea-primary');
    await capture('ea','.ea-renstra-dialog[open]',true);
    await find('.ea-renstra-dialog').getByRole('button',{name:'Cancel'}).click();
    await click('.ea-workspace-heading .ea-atlas-link');
    await click('.ea-node[data-ea-node="annual"]');
    await find('.ea-wizard-division select').selectOption({index:1});
    await click('.ea-review-intro button');
    await capture('rkat','.ea-rkat-dialog[open]',true);
    await click('.ea-rkat-dialog .studio-window-close');
    await find('.ea-rkat-dialog[open]').waitFor({state:'hidden'});
    await click('.ea-wizard-top .ea-atlas-link');
    await click('.ea-node[data-ea-node="project-management"]');
    await click('.ea-pm-portfolio-actions .ea-primary');
    await capture('project','.ea-qa-dialog[open]',true);
    await click('.ea-qa-dialog .studio-window-close');
    await find('.ea-toolbar').getByRole('button',{name:'Back to Lobby'}).click();
    await click('.lobby-node--studio');
    await find('.studio-universe-workspace:not([data-studio-transition])').waitFor();
    await click('.studio-command-heading .du-info');
    await capture('guide','.du-guide[open]',true);
    await page.keyboard.press('Escape');
    for(const section of ['connections','datasets','pipelines','charts','designer','scheduler','forensics']){
      await click('.studio-universe-workspace .studio-command-card--'+section);
      await find(folder+' .studio-window-content > :visible').waitFor();
      await capture(section);
      if(section==='connections'){
        await click('.studio-connections .u-dataset-action.is-primary');
        await page.locator('.connection-catalog-item').filter({hasText:/SQL Server/}).first().click();
        await find('#connection-form input').waitFor();
        await capture('new-connection');
      }
      if(section==='datasets'){
        await click('button.datasets-action:has-text("Health Status")');
        await capture('health','.dhc-guide[open]',true);
        await page.keyboard.press('Escape');
        await click('.datasets-catalog-create');
        await capture('new-dataset');
        await click('.datasets-picker input[role=combobox]');
        await click('.datasets-picker-menu [role=option]');
        await click('.datasets-query-choice button:has-text("SQL Query")');
        await click('.sql-workbench-toolbar button:has-text("Perbesar")');
        await find('.sql-workbench.is-expanded .cm-content').fill("SELECT 1 AS demo");
        await capture('sql','.sql-workbench.is-expanded');
        await click('.sql-workbench-toolbar button:has-text("Tutup editor")');
      }
      if(section==='scheduler'){
        await click('.studio-dense-toolbar button:has-text("Jadwal baru")');
        await capture('schedule','.ca-scheduler-form.studio-dense-dialog');
        await click('.ca-scheduler-form-heading button');
      }
      if(section==='charts'){
        await click('.u-dataset-action:visible:has-text("Chart baru")');
        await click('.ca-chart-command:has-text("PROPERTIES")');
        await capture('chart-settings','.ca-chart-settings-modal');
        await click('.ca-chart-settings-folder button');
      }
      if(section==='designer'){
        await click('.datasets-catalog-create:visible');
        await click('button:has-text("Dashboard Properties")');
        await capture('dashboard-settings','.dd-settings-dialog');
        await click('.dd-settings-title button');
      }
      await closeFolder();
    }
    assert.deepEqual(errors,[]);
    console.log('PASS '+theme);
  }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1});
