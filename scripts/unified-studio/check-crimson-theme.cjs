// Exercise the local Docker bundle. Only frontend assets reach localhost.
const { chromium } = require('playwright-core');
const assert = require('node:assert/strict');
const path = require('node:path');
const base = 'http://localhost:8080';
const userId = '11111111-1111-4111-8111-111111111111';
const routes = ['user_management','group_management','data_studio','dashboard_folder','my_account',
  'studio_datasets','studio_charts','studio_pipelines','studio_designer','studio_scheduler','studio_forensics'];
const sample = (kind,category,name) => ({key:kind,datasetId:kind,category,name,kind,time:new Date().toISOString(),read:false});
const failure = sample('refresh','health','DailyTrackingQuery');
const review = sample('pending','forensics','RevenueMonthly');
const resolved = {...sample('scan','health','VisitSummary'),resolvedAt:new Date().toISOString()};
const colors = {fail:'rgb(255, 112, 120)', review:'rgb(255, 204, 97)', ok:'rgb(96, 226, 188)', wait:'rgb(255, 204, 97)'};

function fixture(state) {
  const items = state==='fail'?[failure,review]:state==='review'?[review]:[];
  const rows = ['health','forensics'].map(topic=>{
    const issue = items.find(item=>item.category===topic);
    return {topic, total:1, complete:state==='wait'?0:1, count:issue?1:0,
      state:issue?(issue===failure?'fail':'review'):(state==='wait'?'wait':'ok')};
  });
  return {items,resolved:[resolved],telegram:{},asOf:Date.now(),
    card:{state,count:items.length,unavailable:false,rows}};
}

(async()=>{
  const browser=await chromium.launch({channel:'chrome',headless:true});
  try {
    const page=await browser.newPage({deviceScaleFactor:process.env.CA_BLACK_ONLY?2:1,viewport:{width:1440,height:840},serviceWorkers:'block',reducedMotion:'reduce'});
    const errors=[];
    page.on('pageerror',e=>errors.push(e.message));
    page.setDefaultTimeout(9000);
    let signedIn=false,state='ok';
    await page.addInitScript(id=>{
      localStorage.setItem('core_login_onboarding_v1','done');
      localStorage.setItem('core_postlogin_onboarding_v1_'+id,'done');
      localStorage.setItem('core_studio_onboarding_v1_'+id,'done');
      window.SpeechRecognition=window.webkitSpeechRecognition=class {start(){} abort(){}};
    },userId);
    await page.route('**/*',route=>{
      const request=route.request(),url=new URL(request.url());
      if(url.origin!==base)return route.abort();
      const json=data=>route.fulfill({json:data});
      if(url.pathname==='/voice-api/api/auth/session')return json(signedIn?{
        success:true,code:'SESSION_VALID',user:{user_id:userId,username:'demo',display_name:'Ronald'},
        access:{groups:[],menus:routes.map(route_key=>({route_key}))}
      }:{success:false,code:'NO_SESSION'});
      if(url.pathname==='/voice-api/api/studio/notifications')return json({success:true,data:fixture(state)});
      if(url.pathname.includes('/native-connections/')||url.pathname.endsWith('/native-pipeline-outputs'))return json({success:true,data:[]});
      if(url.pathname==='/voice-api/api/management/users')return json({
        success:true,page:1,total_items:1,total_pages:1,
        summary:{total_users:1,active_users:1,inactive_users:0,voice_enrolled:0},
        items:[{user_id:userId,username:'demo',display_name:'Demo',is_active:true,voice_enrolled:false}],
      });
      if(request.method()!=='GET'||url.pathname.startsWith('/voice-api/'))return json({});
      return route.continue();
    });
    const capture=async name=>{
      if(process.env.CA_SCREEN_DIR)await page.screenshot({path:path.join(process.env.CA_SCREEN_DIR,'crimson-'+name+'.png')});
    };
    async function choose(name) {
      await page.locator('.ds-theme-trigger:visible').first().click();
      await page.getByRole('menuitemradio').filter({hasText:name}).click();
    }
    async function checkMenu() {
      const cards=page.locator('.studio-command-stage .studio-command-card:visible');
      const card=cards.and(page.locator(':not(:disabled)')).first();
      await card.waitFor();
      await page.mouse.move(2,2);
      assert.ok(await cards.evaluateAll(nodes=>nodes.every(node=>parseFloat(getComputedStyle(node,'::before').height)>45)),
        'Every menu needs a full-height surface, including the top center menu');
      const waitForHighlight=async()=>page.waitForFunction(el=>Number(getComputedStyle(el,'::before').opacity)===1,await card.elementHandle());
      const waitForRest=async()=>page.waitForFunction(el=>Number(getComputedStyle(el,'::before').opacity)<.9,await card.elementHandle());
      await waitForRest();
      const layer=()=>card.evaluate(el=>{
        const style=getComputedStyle(el,'::before');
        return {opacity:Number(style.opacity),mask:style.maskImage,fill:style.backgroundImage};
      });
      const resting=await layer();
      assert.match(resting.mask,/linear-gradient/);
      assert.match(resting.fill,/gradient/);
      assert.ok(resting.opacity>0 && resting.opacity<1);
      await card.hover();
      await waitForHighlight();
      await page.mouse.move(2,2);
      await page.keyboard.press('Tab');
      await card.focus();
      assert.ok(await card.evaluate(el=>el.matches(':focus-visible')));
      await waitForHighlight();
      await card.evaluate(el=>el.blur());
      await waitForRest();
    }
    if(process.env.CA_BLACK_ONLY){
      signedIn=true;
      await page.goto(base+'/?core_view=app');
      await page.locator('.lobby-command-tools').waitFor();
      await choose('Cosmic Black');
      async function checkCenter(name,width,height){
        await page.setViewportSize({width,height});
        const core=page.locator('.studio-orb-area:visible .studio-login-core canvas').first();
        await core.waitFor();
        await page.waitForTimeout(900);
        const positions=await core.evaluate(canvas=>{
          const area=canvas.closest('.studio-orb-area').getBoundingClientRect();
          const rect=canvas.getBoundingClientRect();
          return {area:area.width,canvas:rect.width,dx:rect.x+rect.width/2-area.x-area.width/2,dy:rect.y+rect.height/2-area.y-area.height/2};
        });
        console.log(name,width,positions);
        await capture(name);
        assert.ok(Math.abs(positions.dx)<1 && Math.abs(positions.dy)<1,'Orb off center');
      }
      await checkCenter('black-lobby',1696,894);
      await page.locator('.lobby-node--studio').click();
      await page.locator('.studio-universe-workspace:not([data-studio-transition])').waitFor();
      await checkCenter('black-studio',1696,894);
      await checkCenter('black-laptop',1280,720);
      await checkCenter('black-mobile',390,844);
      assert.deepEqual(errors,[]);
      return;
    }
    const lyra=Boolean(process.env.CA_LYRA_ONLY);
    const scene=lyra?'lyra':'aureum';
    const themeName=lyra?'Lyra Dawn':'Helios Crown';
    const themeId=lyra?'lyra-dawn':'aureum-eclipse';
    async function checkDaylight(view) {
      await page.locator(`html[data-theme=${themeId}][data-appearance=light] .${scene}-core canvas:visible`).first().waitFor();
      const layers=[`.${scene}-sky canvas`,`.${scene}-core canvas`];
      await page.waitForFunction(selectors=>selectors.every(selector=>{
        const c=document.querySelector(selector);
        return c && c.width>1 && c.getContext('2d').getImageData(c.width/2,c.height/2,1,1).data[3]>0;
      }),layers);
      if(lyra){
        const constellation=page.locator('.lyra-constellation');
        await constellation.waitFor();
        const opacity=await constellation.evaluate(c=>Number(getComputedStyle(c).opacity));
        assert.ok(opacity>0 && opacity<=.5,'Lyra should remain a subtle background detail');
        assert.ok(await constellation.evaluate(c=>{
          const b=c.getBoundingClientRect();
          return b.left>=0 && b.right<=innerWidth && b.top>=0 && b.bottom<=innerHeight &&
            Math.abs(b.width/b.height-10.4/7.4)<.03;
        }),'Lyra should fit without stretching');
        layers.push('.lyra-constellation');
      }
      assert.equal(await page.locator('.login-theme-starfield,.core-workspace-starfield').count(),0);
      if(lyra)assert.equal(await page.locator('.studio-core-reticle:visible,.saturn-core:visible').count(),0);
      if(view!=='login')await checkMenu();
      if(lyra && view!=='login'){
        const planet=await page.locator('.studio-orb-area .lyra-core canvas:visible').first().boundingBox();
        const caption=await page.locator('.studio-orb-area .studio-orb-caption:visible').first().boundingBox();
        assert.ok(planet.y+planet.height*.774<caption.y, 'The planet must clear the caption');
      }
      await capture(scene+'-'+view);
      await page.emulateMedia({reducedMotion:'no-preference'});
      const sample=()=>page.evaluate(selectors=>selectors.map(selector=>{
        const c=document.querySelector(selector);
        const data=c.getContext('2d').getImageData(0,0,c.width,c.height).data;
        let hash=0;
        for(let i=0;i<data.length;i+=404)hash=(Math.imul(hash,31)+data[i])|0;
        return hash;
      }),layers);
      const before=await sample();
      await page.waitForTimeout(950);
      const after=await sample();
      assert.ok(after.every((v,i)=>v!==before[i]),themeName+' should animate every sky and planet layer');
      await page.emulateMedia({reducedMotion:'reduce'});
      await page.waitForTimeout(180);
      const frozen=await sample();
      await page.waitForTimeout(200);
      assert.deepEqual(await sample(),frozen);
      console.log('PASS',themeName,view,'motion and reduced motion');
    }
    async function checkDaylightFolder(name,trigger){
      await page.locator(trigger).click();
      const overlay=page.locator('.studio-window-overlay:visible');
      await overlay.waitFor();
      const background=await overlay.evaluate(el=>getComputedStyle(el).backgroundColor);
      assert.equal(background,lyra?'rgba(36, 16, 46, 0.43)':'rgba(44, 33, 21, 0.42)');
      assert.ok(await overlay.locator('.studio-window').evaluate(el=>getComputedStyle(el).backgroundImage.includes('radial-gradient')));
      if(name==='users'){
        await overlay.locator('.user-catalog-row').first().waitFor();
        assert.ok((await overlay.locator('.studio-window-heading').boundingBox()).width>55);
        assert.equal(await overlay.locator('.user-management-root').evaluate(el=>getComputedStyle(el).backgroundImage),'none');
        assert.equal(await overlay.locator('.user-catalog-row .text-emerald-300').first().evaluate(el=>getComputedStyle(el).color),'rgb(8, 102, 71)');
      }
      await capture(scene+'-'+name);
      await overlay.locator('.studio-window-close').first().click();
      await overlay.waitFor({state:'hidden'});
      console.log('PASS',themeName,name,'folder');
    }
    if(lyra || process.env.CA_AUREUM_ONLY){
      await page.goto(base+'/?core_view=login&mode=manual');
      await choose(themeName);
      await page.reload();
      await checkDaylight('login');
      signedIn=true;
      await page.goto(base+'/?core_view=app');
      await page.locator('.lobby-command-tools').waitFor();
      await checkDaylight('lobby');
      await checkDaylightFolder('users','.lobby-node--users');
      await page.setViewportSize({width:390,height:844});
      await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
      assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
      assert.equal(await page.locator(`.studio-orb-area .${scene}-core`).evaluate(el=>getComputedStyle(el).opacity),'1');
      await capture(scene+'-mobile');
      await page.setViewportSize({width:1352,height:728});
      await choose('Crimson Nebula');
      await checkMenu();
      await capture('updated-lobby');
      await page.locator('.lobby-node--studio').click();
      await page.locator('.studio-universe-workspace:not([data-studio-transition])').waitFor();
      await checkMenu();
      await capture('updated-studio');
      await choose(themeName);
      await checkDaylight('studio');
      await checkDaylightFolder('datasets','.studio-universe-workspace .studio-command-card--datasets');
      await choose('Saturn Veil');
      assert.equal(await page.locator('.aureum-sky,.aureum-core,.crimson-core,.lyra-sky,.lyra-core,.lyra-constellation').count(),0);
      assert.deepEqual(errors,[]);
      console.log('PASS translucent menus, pointer and keyboard focus, saved appearance and theme switch');
      return;
    }
    const main=page.locator('html[data-theme="crimson-nebula"]');
    const checkScene=async()=>{
      await main.locator('.crimson-core canvas:visible').first().waitFor();
      await page.waitForFunction(()=>['.crimson-core canvas','.crimson-sky canvas'].every(selector=>{
        const canvas=document.querySelector(selector);
        return canvas && canvas.getContext('2d').getImageData(canvas.width/2,canvas.height/2,1,1).data[3]>0;
      }));
      assert.equal(await main.evaluate(el=>getComputedStyle(el).getPropertyValue('--core-bg').trim().toLowerCase()),'#190810');
    };
    const checkMotion=async screen=>{
      await page.emulateMedia({reducedMotion:'no-preference'});
      const movement=await page.evaluate(async()=>{
        const read=(selector,size)=>{
          const canvas=document.querySelector(selector);
          // Crop the center of the disk, well inside every satellite orbit.
          const w=Math.floor(canvas.width*size),h=Math.floor(canvas.height*size);
          return canvas.getContext('2d').getImageData((canvas.width-w)/2,(canvas.height-h)/2,w,h).data;
        };
        const sample=()=>[read('.crimson-core canvas',.12),read('.crimson-sky canvas',.95)];
        const first=sample();
        await new Promise(resolve=>setTimeout(resolve,900));
        return sample().map((pixels,index)=>{
          let changed=0;
          for(let i=0;i<pixels.length;i+=4){
            const offset=index?i+3:i;
            if(Math.abs(pixels[offset]-first[index][offset])>5)changed++;
          }
          return Math.round(changed*400/pixels.length);
        });
      });
      console.log(screen,'changed pixels over 900 ms (%)',movement);
      assert.ok(movement[0]>20,'The planet surface appears stationary');
      assert.ok(movement[1]>8,'The nebula appears stationary');
      if(screen==='login'||screen==='lobby'){
        // Detect the first gold peak at the upper-right limb in both layouts.
        await page.waitForFunction(()=>{
          const canvas=document.querySelector('.crimson-core canvas');
          const x=canvas.width*(.5+164*Math.cos(.82)/780);
          const y=canvas.height*(.5-164*Math.sin(.82)/780);
          const [r,g,b,a]=canvas.getContext('2d').getImageData(x,y,1,1).data;
          return r>240&&g>206&&b>146&&a>230;
        },null,{polling:100});
        await capture(screen+'-flare');
        await page.waitForFunction(()=>{
          const echo=document.querySelector('.crimson-sky canvas:nth-of-type(2)');
          return echo?.width>1&&echo.getContext('2d').getImageData(0,0,echo.width,echo.height).data.some((v,i)=>i%4===3&&v>50);
        },null,{polling:120});
        await page.waitForTimeout(500);
        await capture(screen+'-echo');
        console.log('PASS',screen,'limb flare and expanding wave');
      }
      await page.emulateMedia({reducedMotion:'reduce'});
      await page.waitForFunction(()=>document.querySelector('.crimson-sky canvas:nth-of-type(2)')?.width===1);
      const frozen=()=>page.evaluate(()=>[...document.querySelectorAll('.crimson-core canvas,.crimson-sky canvas')].map(el=>el.toDataURL()));
      await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
      const still=await frozen();
      await page.waitForTimeout(160);
      assert.ok((await frozen()).every((data,i)=>data===still[i]),'Reduced motion should freeze planet and clouds');
    };
    await page.goto(base+'/?core_view=login&mode=manual');
    await choose('Crimson Nebula');
    await checkScene();
    const checkCaption=async()=>{
      const center=async node=>{
        const rect=await node.boundingBox();
        return rect.x+rect.width/2;
      };
      const core=await center(main.locator('.crimson-core').first());
      const caption=await center(page.getByText('AUTONOMOUS NEURAL VOICE GATEWAY',{exact:true}));
      assert.ok(Math.abs(core-caption)<2,`Core at ${core}, caption at ${caption}`);
    };
    await checkCaption();
    await checkMotion('login');
    await capture('login');
    await page.reload();
    await checkScene();
    await checkCaption();
    console.log('PASS login, planet, nebula and saved appearance');
    signedIn=true;
    await page.goto(base+'/?core_view=app');
    const lobby=page.locator('.lobby-command-tools');
    const studio=page.locator('.studio-workspace-header');
    const modal=page.locator('.ca-alert-modal[open]');
    const close=async()=>{await page.keyboard.press('Escape');await modal.waitFor({state:'detached'})};
    const verify=async(node,expected)=>{
      await node.waitFor();
      assert.equal(await node.evaluate(el=>getComputedStyle(el).color),colors[expected]);
    };
    const preview=page.locator('.ca-alert-summary');
    const refresh=async next=>{
      state=next;
      const response=page.waitForResponse(r=>r.url().endsWith('/api/studio/notifications'));
      await page.evaluate(()=>document.dispatchEvent(new Event('visibilitychange')));
      await (await response).finished();
      await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
    };
    await lobby.locator('.ca-alert-bell').waitFor();
    await checkScene();
    await checkMotion('lobby');
    assert.equal(await preview.count(),0,'No persistent all-clear notification');
    await capture('lobby');
    await refresh('review');
    await verify(preview,'review');
    await preview.locator('button:last-child').click();
    assert.equal(await preview.count(),0);
    await refresh('review');
    assert.equal(await preview.count(),0,'Dismissed finding should stay hidden on refresh');
    await refresh('fail');
    await verify(preview,'fail');
    await capture('preview');
    await preview.waitFor({state:'detached',timeout:7500});
    assert.equal(await lobby.locator('.ca-alert-badge').textContent(),'2');
    await refresh('fail');
    assert.equal(await preview.count(),0,'Timeout should survive the next poll');
    await lobby.locator('.ca-alert-bell').click();
    await verify(modal.locator('.ca-card-hero h2'),'fail');
    await modal.locator('[data-view=all]').click();
    for(const status of ['fail','review','ok'])await verify(modal.locator('article[data-state='+status+'] .ca-alert-state'),status);
    await capture('all');
    await close();
    for(state of ['review','ok','wait']){
      await lobby.locator('.ca-alert-bell').click();
      await verify(modal.locator('.ca-alert-card[data-state='+state+'] h2'),state);
      await capture(state);
      await close();
    }
    console.log('PASS failed, review, OK, incomplete, resolved and bell');
    state='fail';
    await page.locator('.lobby-node--studio').click();
    await page.locator('.studio-universe-workspace:not([data-studio-transition])').waitFor();
    await checkScene();
    await studio.locator('.ca-alert-badge').waitFor();
    assert.equal(await preview.count(),0,'Workspace changes should not replay known alerts');
    await checkMotion('studio');
    await capture('studio');
    await page.setViewportSize({width:390,height:844});
    await studio.locator('.ca-alert-summary').waitFor({state:'hidden'});
    await studio.locator('.ca-alert-bell').click();
    await verify(modal.locator('.ca-card-hero h2'),'fail');
    await capture('mobile');
    for(const width of [390,320]){
      await page.setViewportSize({width,height:844});
      for(const panel of [modal,modal.locator('.ca-alert-scroll')]){
        const excess=await panel.evaluate(el=>el.scrollWidth-el.clientWidth);
        assert.ok(excess<=1,`Inbox at ${width}px overflows by ${excess}px: ${panel}`);
      }
    }
    await close();
    await page.setViewportSize({width:1352,height:728});
    await choose('Saturn Veil');
    await page.locator('.saturn-core').first().waitFor();
    assert.equal(await page.locator('.crimson-core,.crimson-sky,.ca-alert-summary').count(),0);
    await choose('Crimson Nebula');
    await checkScene();
    assert.deepEqual(errors,[]);
    console.log('PASS studio, responsive inbox and switching themes');
  } finally {await browser.close()}
})().catch(e=>{console.error(e);process.exitCode=1});
