// Run with Node against the local Docker UI. Uses a disposable Chrome profile.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm, writeFile, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

const home = 'http://localhost:8080/';
const profile = await mkdtemp(join(tmpdir(), 'signup-test-'));
const chrome = spawn(process.env.CHROME_BIN || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', [
  '--headless', '--no-first-run', '--no-default-browser-check', '--disable-background-networking',
  '--no-proxy-server', '--enable-unsafe-swiftshader', '--remote-debugging-pipe', '--user-data-dir='+profile, 'about:blank',
], {stdio:['ignore','ignore','ignore','pipe','pipe']});
const closed = once(chrome, 'close');
const pending = new Map();
const requests = [];
let counter = 0, buffer = '';
chrome.stdio[4].setEncoding('utf8').on('data', chunk => {
  const lines = (buffer + chunk).split('\0');
  buffer = lines.pop();
  for (const line of lines) {
    const msg = JSON.parse(line);
    if (msg.method === 'Network.requestWillBeSent') {
      const {method,url} = msg.params.request;
      requests.push({method,url});
    }
    if (process.argv.includes('--unified') && msg.method==='Network.responseReceived'){
      const r=msg.params.response;
      if(r.status>=400 && r.url.includes('/voice-api/')) console.log('HTTP',r.status,new URL(r.url).pathname.split('/studio/').pop());
    }
    if (msg.id) pending.get(msg.id)?.(msg);
  }
});
function send(method, params = {}, sessionId) {
  return new Promise((resolve, reject) => {
    const id = ++counter;
    const timeout = setTimeout(() => reject(Error('Timeout '+method)), 20000);
    pending.set(id, msg => {
      clearTimeout(timeout);
      pending.delete(id);
      if (msg.error) reject(Error(msg.error.message));
      else resolve(msg.result);
    });
    chrome.stdio[3].write(JSON.stringify({id, method, params, sessionId})+'\0');
  });
}
try {
  await once(chrome,'spawn');
  const {targetId} = await send('Target.createTarget',{url:'about:blank'});
  const {sessionId} = await send('Target.attachToTarget',{targetId, flatten:true});
  const command = (method,params) => send(method,params,sessionId);
  await command('Network.enable');
  await command('Page.enable');
  async function evaluate(expression) {
    const {result,exceptionDetails} = await command('Runtime.evaluate',{expression,returnByValue:true});
    if (exceptionDetails) throw Error(exceptionDetails.exception?.description || exceptionDetails.text);
    return result.value;
  }
  const q = selector => 'document.querySelector('+JSON.stringify(selector)+')';
  const click = async s => { await evaluate(q(s)+'.click()'); await delay(55); };
  async function waitFor(selector) {
    for (let i=0; i<100; i++) {
      if (await evaluate('!!'+q(selector))) return;
      await delay(100);
    }
    await shot('studio-failed');
    throw Error('Missing '+selector+' '+await evaluate('document.body.innerText.slice(-240)'));
  }
  async function shot(name) {
    if (!process.env.SIGNUP_SCREENSHOTS) return;
    await delay(400);
    const {data} = await command('Page.captureScreenshot',{format:'png'});
    await writeFile(join(process.env.SIGNUP_SCREENSHOTS,'signup-'+name+'.png'),Buffer.from(data,'base64'));
  }
  const viewport = (width,height) => command('Emulation.setDeviceMetricsOverride',{width,height,deviceScaleFactor:1,mobile:width<600});
  async function step(name) {
    await waitFor('[data-step='+name+']');
    const overflow = await evaluate("Array.from(document.querySelectorAll('.su-panel,.su-top,.su-actions,.su-progress,.su-grid,.su-invite,.su-choice')).filter(el=>el.scrollWidth>el.clientWidth+2 || el.getBoundingClientRect().right>innerWidth+1).map(el=>el.className)");
    assert.deepEqual(overflow,[], name+' overflow '+overflow);
  }
  const submit = async name => { await click('.su-actions button[type=submit]'); await step(name); };
  const input = async (s,v) => {
    await evaluate("(()=>{const el="+q(s)+";Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(el,"+JSON.stringify(v)+");el.dispatchEvent(new Event('input',{bubbles:true}))})()");
    await delay(40);
  };
  for (const [w,h] of [[1440,900],[390,844]]) {
    await viewport(w,h);
    if(process.argv.includes('--unified')){
      const {email,password,slug}=JSON.parse(await readFile(process.env.STUDIO_LOCAL_TEST,'utf8'));
      assert.ok(email.endsWith('@example.org'));
      await command('Network.clearBrowserCookies');
      await command('Page.navigate',{url:home+'?core_view=organization'});
      await step('login');
      await input('[name=email]',email);await input('[name=password]',password);
      await click('.login-portal-root form button[type=submit]');
      await step('home');
      assert.equal(await evaluate(q('[data-org=active]')+'.value'),slug);
      const studioButton='[data-panel="Data Studio"]';
      if(await evaluate(q(studioButton)+'.disabled')){
        assert.ok(await evaluate(q('[data-panel="Dashboards"]')+'.disabled'));
        await shot('provisioning-'+w);
        console.log('Waiting for Studio without page reload', w);
        for(let attempt=0;attempt<120 && await evaluate(q(studioButton)+'.disabled');attempt++){
          await delay(1000);
        }
      } else if(process.argv.includes('--expect-pending') && w===1440) {
        throw Error('Expected pending Studio');
      }
      assert.ok(await evaluate('!'+q(studioButton)+'.disabled'));
      assert.ok(await evaluate('!'+q('[data-panel="Dashboards"]')+'.disabled'));
      await click('[data-panel="Data Studio"]');
      for(const id of ['connections','datasets','pipelines','forensics','charts','designer','scheduler']){
        const card='[data-tour=studio-'+id+']';
        await waitFor(card);
        await click(card);await delay(1050);
        await waitFor('.studio-window-content');
        const summary=await evaluate(q('.studio-window-content')+'.innerText.slice(0,100)');
        console.log(id,w,summary.replaceAll('\n',' '));
        assert.ok(summary.trim());
        if(id==='connections'){
          await click('.connections-page button.is-primary');
          await waitFor('.connector-category-section button:enabled');
          await evaluate('Array.from(document.querySelectorAll(".connector-category-section button")).find(b=>b.innerText.includes("SQL Server")).click()');
          await waitFor('.connections-page input[type=password]');
        }
        if(id==='datasets') await click('.datasets-catalog-create');
        await shot('unified-'+id+'-'+w);
        await click('.studio-window-close');await delay(600);
      }
      assert.ok(!requests.some(r=>r.url.includes('/voice-api/')&&!r.url.includes('/voice-api/api/local-org/')));
      console.log('PASS isolated native UI',w);
      continue;
    }
    await command('Page.navigate',{url:home});
    const signup = '.ca-landing-header-actions[data-signup-preview] .ca-landing-btn';
    await waitFor(signup);
    assert.ok(await evaluate(q(signup)+'.getBoundingClientRect().width>0'),'Sign Up hidden');
    assert.equal(await evaluate("Array.from(document.querySelectorAll('button')).filter(b=>b.textContent==='Sign Up').length"),2);
    requests.length = 0;
    if (w<600) await evaluate("Array.from(document.querySelectorAll('button')).filter(b=>b.textContent==='Sign Up').at(-1).click()");
    else await click(signup);
    await waitFor('.su-panel:is([data-step=register],[data-step=account])');
    if (process.argv.includes('--organizations')) {
      await step('register');
      const suffix = crypto.randomUUID().slice(0,12);
      console.log('Studio QA',suffix);
      const email = 'ca-browser-'+suffix+'@example.org';
      const password = 'Demo1!'+crypto.randomUUID();
      await shot('register-'+w);
      await click('.su-top button');
      await input('[name=name]','Rani Wijaya');
      await input('[name=email]',email);
      await input('[name=password]',password);
      await input('[name=confirm]',password);
      await submit('path');
      await click('[data-path=create]');
      await step('create');
      await input('.su-grid input','Nusantara Vision '+suffix);
      await submit('modules');
      await click('.su-modules button:nth-child(3)');
      await submit('team');
      await input('.su-invite input','ca-team-'+suffix+'@example.org');
      await submit('review');
      await submit('home');
      await waitFor('.org-code code');
      const code=await evaluate(q('.org-code code')+'.textContent');
      const closeDialog=async()=>{
        await click('.studio-window-close');
        await waitFor('.lobby-command-content:not([inert])');
      };
      const leaveStudio=async()=>{
        await click('.studio-window-close');
        await waitFor('.studio-workspace-header:not([inert])');
        await click('.studio-workspace-header [data-action=studio-exit]');
        await waitFor('.lobby-command-content');
      };
      const login=async (address, next='home')=>{
        await input('[name=email]',address);
        await input('[name=password]',password);
        await click('.login-portal-root form button[type=submit]');
        await step(next);
      };
      const logout=async()=>{
        await click('[data-action=logout]');
        await step('login');
      };
      assert.ok(await evaluate(q('[data-org=active]')+'.innerText.includes("Owner")'));
      await command('Page.reload');
      await delay(550);
      await step('home');
      assert.equal(await evaluate("document.querySelectorAll('.org-code code').length"),0);
      assert.equal(await evaluate("document.querySelectorAll('.lobby-command-stage button[data-panel]:not([data-panel=organization])').length"),4);
      await shot('org-lobby-'+w);
      await click('[data-panel="Data Studio"]');
      await waitFor('[data-tour=studio-connections]');
      assert.equal(await evaluate("document.querySelectorAll('.studio-module-stage .studio-command-card').length"),7);
      await shot('org-studio-'+w);
      await click('[data-tour=studio-connections]');
      const saveStudio = async name=>{
        await waitFor('.os-grid:not(:disabled) input[name=name]');
        await input('.os-grid input[name=name]',name);
        await click('[data-studio=save]');
      };
      await saveStudio('CSV Cabang');
      await waitFor('[data-studio=new-dataset]');
      await click('[data-studio=new-dataset]');
      await click('[data-studio=example]');
      await saveStudio('Pendapatan Cabang');
      await waitFor('.os-preview tbody tr:nth-child(6)');
      await step('home');
      await shot('studio-data-'+w);
      await click('[data-studio=analyze]');
      await waitFor('.org-analysis tbody td');
      assert.ok(await evaluate(q('.org-analysis')+'.innerText.includes("Jakarta")'));
      await click('.org-analysis .az-modes button:nth-child(2)');
      await waitFor('.org-analysis .az-pivot-body tbody td');
      await click('.org-analysis .az-fullscreen');
      await shot('org-pivot-'+w);
      await click('.az-fullscreen');
      await click('.org-analysis .az-save');
      await waitFor('.az-dialog-save input.az-title');
      await input('.az-dialog-save input.az-title','Revenue by Branch');
      await click('.az-dialog-save .az-confirm');
      await waitFor('.org-analysis .az-notice b');
      await click('.org-analysis .az-saved');
      await waitFor('.az-dialog-library .az-open');
      await click('.az-dialog-library .az-open');
      await waitFor('.org-analysis .az-pivot-body tbody td');
      await click('.org-analysis > div:first-child button');
      await waitFor('[data-studio=new-pipeline]');
      await click('[data-studio=new-pipeline]');
      await saveStudio('Total per Cabang');
      await waitFor('[data-studio=run]');
      await waitFor('.os-preview tbody tr:nth-child(3)');
      assert.equal(await evaluate(q('.os-preview tbody td:nth-child(2)')+'.textContent'),'900000');
      await click('[data-studio=run]');
      await waitFor('.os-grid .os-bar select option:nth-child(2)');
      await step('home');
      await shot('studio-flow-'+w);
      await click('[data-studio=dataset]');
      await waitFor('.os-grid details summary');
      await click('.os-grid details summary');
      await evaluate("(()=>{const file=document.querySelector('.os-file input[type=file]');const dt=new DataTransfer();dt.items.add(new File(['Branch,Quarter,Revenue\\nJakarta,Q3,800000\\n'], 'branch.csv',{type:'text/csv'}));file.files=dt.files;file.dispatchEvent(new Event('change',{bubbles:true}))})()");
      await click('[data-studio=run]');
      await waitFor('.os-grid .os-bar select option:nth-child(2)');
      assert.equal(await evaluate(q('.os-preview tbody td:nth-child(3)')+'.textContent'),'800000');
      await evaluate("(()=>{const v=document.querySelector('.os-grid .os-bar select');v.selectedIndex=1;v.dispatchEvent(new Event('change',{bubbles:true}))})()");
      await waitFor('.os-preview tbody tr:nth-child(6)');
      console.log('PASS Studio CSV, upload, pipeline, second run, history',w);
      async function editTool(key,name) {
        await click('[data-tool='+key+']');
        await waitFor('.os-tools input[name=name]');
        await input('.os-tools input[name=name]',name);
      }
      await editTool('chart','Branch Revenue');
      await click('[data-save=chart]');
      await waitFor('.os-plot .recharts-bar');
      await step('home');
      await shot('studio-chart-'+w);
      await editTool('check','Review');
      await click('.os-keys input');
      await click('[data-save=check]');
      await waitFor('[data-run=done]');
      await step('home');
      await shot('studio-check-'+w);
      await editTool('schedule','Refresh');
      await click('[data-save=schedule]');
      await waitFor('[data-tool-run]');
      await click('.os-tools .os-inline .su-back');
      await waitFor('[data-plan=schedule]');
      await step('home');
      await shot('studio-schedule-'+w);
      await editTool('spark','Spark Branch');
      await step('home');
      await shot('studio-spark-'+w);
      await click('[data-save=spark]');
      await waitFor('[data-tool-run]');
      for(let spin=0;spin<90;spin++){
        if(await evaluate('!!'+q('[data-run=done]')))break;
        await delay(1000);
      }
      await waitFor('[data-run=done]');
      await step('home');
      await shot('studio-job-'+w);
      await click('.os-tools .os-inline .su-back');
      await waitFor('.os-preview td');
      assert.equal(await evaluate(q('.os-preview tbody td:nth-child(2)')+'.textContent'),'800000');
      console.log('PASS Spark output, Forensics, Chart Library and Scheduler',w);
      const startBoard=requests.length;
      await click('[data-studio=designer]');
      await waitFor('[data-board=new]:enabled');
      await click('[data-board=new]');
      await waitFor('.dd-palette-tabs button:nth-child(3)');
      await input('[aria-label="Nama dashboard"]','Branch overview');
      await click('.dd-palette-tabs button:nth-child(3)');
      await waitFor('.dd-catalog-item button[aria-label="Tambahkan Branch Revenue"]');
      await click('.dd-catalog-item button');
      await waitFor('.dd-card .recharts-bar');
      await shot('designer-'+w);
      await click('.dd-header-actions button:nth-child(2)');
      await waitFor('.dd-settings-backdrop .dd-settings-title');
      assert.ok(await evaluate("(()=>{const el=document.querySelector('.dd-settings-title');const box=el.getBoundingClientRect();return el.contains(document.elementFromPoint(box.left+12,box.top+12))})()"),'Settings hidden');
      await click('.dd-settings-title button');
      await click('.dd-header-actions button.is-primary');
      await waitFor('[data-board=publish]:enabled');
      assert.equal(await evaluate(q('.od-page article h2')+'.textContent'),'Branch overview');
      await click('[data-board=publish]');
      await waitFor('[data-board=unpublish]:enabled');
      await leaveStudio();
      await click('[data-panel=Dashboards]');
      await waitFor('.org-library .datasets-catalog-row');
      await click('.org-library .datasets-catalog-row');
      await waitFor('[data-board=open]:enabled');
      assert.equal(await evaluate(q('.org-library h2.deck-title, .deck-inspector-title h2')+'.textContent'),'Branch overview');
      assert.equal(await evaluate('document.querySelectorAll("[data-board=new],[data-board=archive]").length'),0);
      await shot('library-'+w);
      await click('[data-board=open]');
      await waitFor('.dd-shell-viewer .dd-card .recharts-bar');
      assert.equal(await evaluate("document.querySelectorAll('.dd-palette-tabs,.dd-header-actions button.is-primary').length"),0);
      await shot('dashboard-'+w);
      if(w<600) assert.ok(await evaluate(q('.dd-card')+'.getBoundingClientRect().width>innerWidth*0.75'),'Narrow chart on mobile');
      await click('.dd-header-actions button');
      await waitFor('.org-library .datasets-catalog-row');
      await closeDialog();
      await waitFor('[data-panel=organization]');
      assert.ok(!requests.slice(startBoard).some(r=>r.url.includes('/api/studio/')),'Unexpected native Studio request');
      console.log('PASS organization dashboard edit, publish and library view',w);
      await click('[data-panel=organization]');
      await click('.org-storage summary');
      const schema = await evaluate(q('.org-storage .su-row:nth-of-type(2) code')+'.innerText');
      assert.match(schema,/^ca_tenant_[0-9a-f]{32}$/);
      assert.match(await evaluate(q('.org-storage summary')+'.innerText'),/Ready|Siap/);
      await step('home');
      await shot('saved-'+w);
      await closeDialog();
      await logout();
      await login(email);
      assert.equal(await evaluate(q('[data-org=active]')+'.value'),'nusantara-vision-'+suffix);
      await click('[data-panel=organization]');
      assert.equal(await evaluate(q('.org-storage .su-row:nth-of-type(2) code')+'.textContent'),schema);
      await closeDialog();
      await logout();
      const teammate='ca-team-'+suffix+'@example.org';
      await shot('org-login-'+w);
      await click('[data-action=register]');
      await input('[name=name]','Dina Pratiwi');
      await input('[name=email]',teammate);
      await input('[name=password]',password);
      await input('[name=confirm]',password);
      await submit('path');
      await click('[data-path=join]');
      await input('.su-content label input',code);
      await submit('home');
      assert.equal(await evaluate("document.querySelectorAll('.lobby-command-stage button[data-panel]:not([data-panel=organization])').length"),0);
      await logout();
      await login(email);
      await click('[data-panel=users]');
      await waitFor('.ol-line select');
      await shot('users-'+w);
      await closeDialog();
      await click('[data-panel=groups]');
      await click('[data-action=new-group]');
      await input('[name=groupName]','Finance');
      await click('[value=Datasets]');
      await click('.ol-columns section:last-child input[type=checkbox]');
      await shot('group-edit-'+w);
      await click('.ol-editor [type=submit]');
      await waitFor('[data-group=Finance]');
      await closeDialog();
      await logout();
      await login(teammate);
      assert.equal(await evaluate("document.querySelectorAll('.lobby-command-stage button[data-panel]:not([data-panel=organization])').length"),1);
      await click('[data-panel="Data Studio"]');
      await waitFor('[data-tour=studio-datasets]');
      assert.equal(await evaluate("document.querySelectorAll('.studio-module-stage .studio-command-card').length"),1);
      await click('[data-tour=studio-datasets]');
      await waitFor('.os-preview tbody tr');
      assert.equal(await evaluate(q('.os-preview tbody td:nth-child(3)')+'.textContent'),'800000');
      assert.equal(await evaluate("document.querySelectorAll('.os-root nav button').length"),1);
      assert.equal(await evaluate("document.querySelectorAll('.os-grid form,[data-studio=new]').length"),0);
      await step('home');
      await leaveStudio();
      await click('[data-action=setup]');
      await click('[data-path=create]');
      await input('.su-grid input','Independent '+suffix);
      await submit('modules');
      await submit('team');
      await submit('review');
      await submit('home');
      assert.equal(await evaluate(q('[data-org=active]')+'.value'),'independent-'+suffix);
      await click('[data-panel=groups]');
      assert.equal(await evaluate("document.querySelectorAll('[data-group]').length"),0);
      await closeDialog();
      await evaluate("(()=>{const select=document.querySelector('[data-org=active]');select.value='nusantara-vision-"+suffix+"';select.dispatchEvent(new Event('change',{bubbles:true}))})()");
      await waitFor('[data-org=active]:has(option:checked[value="nusantara-vision-'+suffix+'"])');
      await waitFor('.lobby-command-stage:not(:has([data-panel=users]))');
      assert.equal(await evaluate("document.querySelectorAll('.lobby-command-stage button[data-panel]:not([data-panel=organization])').length"),1);
      await logout();
      await login(teammate);
      assert.equal(await evaluate(q('[data-org=active]')+'.value'),'nusantara-vision-'+suffix);
      assert.equal(await evaluate("document.querySelectorAll('.lobby-command-stage button[data-panel]:not([data-panel=organization])').length"),1);
      await logout();
      const unexpected=requests.filter(r=>r.url.includes('/voice-api/')&&!r.url.includes('/voice-api/api/local-org/'));
      assert.deepEqual(unexpected.map(r=>new URL(r.url).pathname),[]);
      console.log('PASS signup, login, invitations, Users, Groups & Access, switching, limited Lobby',w,h,suffix);
      continue;
    }
    if (await evaluate('!!'+q('.org-auth'))) {
      await click('a[href="/?core_view=signup-demo"]');
      requests.length = 0;
    }
    await step('account');
    assert.equal(await evaluate(q('#su-name')+'.value'),'');
    await shot('account-'+w);
    await click('.su-top button');
    assert.equal(await evaluate(q('.su-page')+'.lang'),'id');
    const sample = '.su-row .su-link';
    await click(sample);
    await input('.su-grid label:last-child input','misMatch123');
    await submit('account');
    await waitFor('.su-error');
    await click(sample);
    await submit('verify');
    await input('.su-otp','000000');
    await submit('verify');
    await waitFor('.su-error');
    await click('.su-example button');
    await click('.su-content>.su-link');
    await submit('path');
    await shot('path-'+w);
    await click('[data-path=create]');
    await step('create');
    await click(sample);
    await shot('create-'+w);
    await submit('modules');
    await click('.su-modules button:nth-child(3)');
    await submit('team');
    await click(sample);
    await input('.su-invite input','rani@example.com');
    await submit('team');
    await waitFor('.su-error');
    await click(sample);
    await submit('review');
    assert.match(await evaluate(q('.su-review')+'.innerText'),/finance@example.com/);
    await click('.su-review div:nth-child(2) button');
    await step('modules');
    await submit('team');
    await submit('review');
    await submit('lobby');
    assert.equal(await evaluate("document.querySelectorAll('.su-lobby button').length"),3);
    await click('.su-lobby button:nth-child(2)');
    await click('.su-bars button');
    assert.equal(await evaluate(q('.su-metric strong')+'.innerText'),'8');
    await shot('lobby-'+w);
    await click('.su-actions .su-link');
    await click('[data-path=join]');
    await step('join');
    await click('.su-toggle button:last-child');
    await click('.su-content>.su-link');
    await submit('requested');
    await click('.su-back');
    await click('.su-toggle button:first-child');
    await click('.su-content>.su-link');
    await submit('review');
    await submit('lobby');
    assert.match(await evaluate(q('.su-content')+'.innerText'),/Analyst/);
    await click('.su-actions .su-link');
    await click('[data-path=demo]');
    await submit('lobby');
    assert.equal(await evaluate("document.querySelectorAll('.su-lobby button').length"),6);
    assert.ok(requests.every(r=>r.method==='GET' && (r.url.startsWith(home) || r.url.startsWith('data:')) && !r.url.includes('/voice-api')),'Unexpected network activity');
    await command('Page.reload');
    await delay(400);
    await step('account');
    assert.equal(await evaluate(q('#su-name')+'.value'),'');
    console.log('PASS', w,h,'account, OTP, organization, team, review, lobby, join, request, demo, reset');
  }
} finally {
  chrome.kill('SIGTERM');
  await closed;
  await rm(profile,{recursive:true,force:true,maxRetries:6,retryDelay:200});
}
