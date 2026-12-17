// Render the real Data Studio overview with a static orb and no backend.
import { build } from 'vite';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, rm, writeFile, readFile, readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const root = resolve(import.meta.dirname, '..');
const entry = join(root, 'scripts', 'universe-fixture.jsx');
const fixture = `
import React from 'react';
import {flushSync} from 'react-dom';
import { createRoot } from 'react-dom/client';
import Overview from '../src/dataStudio/DataStudioOverview';
import Connections from '../src/dataStudio/Connections';
import { setAppLanguage } from '../src/onboarding/spotlightLanguage';

const args = new URLSearchParams(location.search);
const query = s=>document.querySelector(s);
const all = s=>Array.from(document.querySelectorAll(s));
const wait = ()=>new Promise(resolve=>setTimeout(resolve,70));
const result = document.querySelector('output');
const assert = (value,reason)=>{if(!value)throw Error(reason);};
const click = async s=>{
  const item=query(s);
  assert(item,'Missing '+s+' '+result.textContent+' '+document.body.innerText.slice(-180));
  item.click();
  await wait();
};
const calls=[];
async function test(){
  assert(innerWidth===Number(args.get('width')),'incorrect viewport '+innerWidth);
  setAppLanguage(args.get('lang'));
  const app=createRoot(document.querySelector('main'),{onUncaughtError:error=>result.textContent=String(error)+' '+error.stack.slice(0,210)});
  flushSync(()=>app.render(<Overview onSelect={(id,origin)=>calls.push([id,origin])}/>));
  await wait();
  const info=query('.du-info');
  assert(info,'missing button '+result.textContent+' '+query('main').innerText.slice(0,120));
  const title=query('.du-title h1').getBoundingClientRect();
  const rect=info.getBoundingClientRect();
  assert(rect.left>=title.right && rect.right<=innerWidth && document.elementFromPoint(rect.x+10,rect.y+10)?.closest('.du-info')===info,'information button covered');
  if(args.get('view')==='home')return;
  info.focus();
  await click('.du-info');
  assert(query('dialog:modal.du-guide'),'modal');
  const box=query('.du-guide').getBoundingClientRect();
  assert(box.width===innerWidth && box.height===innerHeight && !query('.du-folder'),'not full screen');
  assert(getComputedStyle(query('.du-guide'),'::backdrop').backdropFilter.includes('blur'),'missing backdrop blur');
  const nodes=all('.du-map button');
  assert(nodes.length===7 && nodes.length===all('.studio-command-card').length,'module count');
  assert(query('.du-details ol') && query('.du-details h3').textContent===(args.get('lang')==='id'?'Alur utama':'Main workflow'),'language');
  const checkSize=()=>{
    for(const e of all('.du-guide,.du-sheet,.du-heading,.du-scroll,.du-map,.du-details,.du-route,.du-side-node,.du-manual,.du-index,.du-mobile-index,.du-reader,.du-reader article,.du-reader footer,.du-pick-grid,.du-setup-bar,.du-setup-body,.du-steps,.du-illustrated,.du-instructions,.du-fields button,.du-form-view,.du-sample,.du-sample form,.du-sample .connection-catalog,.du-sample .connection-form-section')) {
      assert(e.scrollWidth<=e.clientWidth+1,'overflow '+e.className);
    }
  };
  checkSize();
  if(args.get('view')==='map')return;
  if(args.get('view')==='tech'){
    await click('.du-node:nth-child(2)');
    await click('.du-switch button:last-child');
    return;
  }
  if(['module','component'].includes(args.get('view'))){
    await click('.du-node:nth-child(2)');
    if(args.get('view')==='component')await click('.du-index button:nth-of-type(7)');
    checkSize();
    return;
  }
  const view=args.get('view');
  if(['picker','sql','account','save','preview','bigquery'].includes(view)){
    await click('.du-node:first-child');
    if(view!=='picker'){
      const type=view==='preview'?'sftp':view==='bigquery'?'bigquery':'sqlserver';
      await click('[data-connector="'+type+'"]');
      if(view==='account'||view==='bigquery') await click('.du-steps button:nth-child(2)');
      if(view==='save') await click('.du-steps button:last-child');
      if(view==='sql') await click('.du-fields button:nth-child(2)');
    }
    checkSize();
    return;
  }
  const narrow=innerWidth<=760;
  const requests=[];
  window.fetch = (...args)=>{requests.push(args);throw Error('network request from guide')};
  await click('.du-node:first-child');
  const types=all('[data-connector]').map(e=>e.dataset.connector);
  assert(types.length===17 && new Set(types).size===17,'connection catalog');
  for(const [index,type] of types.entries()){
    await click('[data-connector="'+type+'"]');
    const select=query('.du-source select');
    assert(select.value===type && select.options.length===types.length,'source '+type);
    const tabs=all('.du-steps button');
    assert(tabs.length===(index<8?3:index<11?2:1),'step count '+type);
    for (const tab of tabs) {
      tab.click(); await wait();
      assert(query('.du-sample[disabled][inert]') && !query('#connection-form'),'inert sample '+type);
      assert(!query('.du-sample input:not(:disabled), .du-sample button:not(:disabled)'),'enabled control');
      assert(tab.getAttribute('aria-pressed')==='true','active step');
      checkSize();
      for(const field of all('.du-fields button')){
        field.click(); await new Promise(resolve=>setTimeout(resolve,5));
        const match=query('.du-sample [data-highlight]');
        const name=field.querySelector('strong').textContent;
        assert(match && match.textContent.includes(name),'wrong target '+type+' '+name+' '+match?.textContent);
      }
    }
    if(!index){
      await click('.du-switch button:last-child');
      await click('.du-switch button:first-child');
      assert(query('.du-source select').value===type,'tech to guide');
      const selector=query('.du-source select');
      selector.value='bigquery';selector.dispatchEvent(new Event('change',{bubbles:true}));await wait();
      assert(query('.du-sample input[type=file]') && query('.du-sample').dataset.stage==='details','switch connector');
    }
    await click('.du-module-heading button');
  }
  assert(!requests.length,'unexpected request');
  await click('.du-module-heading button');
  for(const [i,node] of nodes.entries()){
    const title=node.querySelector('strong').innerText;
    node.click();await wait();
    assert(query('.du-module-heading h2')?.innerText===title,'wrong point '+title);
    const reader=query('.du-reader article');
    const mobile=query('.du-mobile-index select');
    const links=all('.du-index button');
    assert(mobile.checkVisibility()===narrow && links[0].checkVisibility()!==narrow,'wrong index layout');
    assert(links.length===[6,9,8,8,6,7,5][i] && mobile.options.length===links.length,'topics '+title);
    assert(reader.querySelector('p').textContent && reader.innerText.includes('Daily Tracking'),'overview '+title);
    assert(links[0].getAttribute('aria-current')==='page' && all('.du-reader li').length===3,'overview steps');
    checkSize();
    for (const [index,link] of links.entries()) {
      reader.scrollTop=reader.scrollHeight;
      if (narrow) {
        mobile.value=index;
        mobile.dispatchEvent(new Event('change',{bubbles:true}));
      } else link.click();
      await wait();
      assert(link.getAttribute('aria-current')==='page' && reader.scrollTop===0,'selection '+link.textContent);
      if(index)assert(query('.du-reader h3').textContent===link.textContent,'topic title');
      assert(!reader.textContent.includes('**') && all('.du-reader li').length===3 && query('.du-outcome p').textContent,'instructions');
      assert(reader.clientHeight>90,'unreadable viewport');
      checkSize();
    }
    await click('.du-next');
    assert(query('.du-mobile-index select').value==='0','return to overview');
    await click('.du-next');
    const lastTopic=query('.du-reader h3').textContent;
    await click('.du-switch button:last-child');
    assert(node.getAttribute('aria-pressed')==='true' && all('.du-details dd').length===3,'technical data');
    assert(!query('.du-manual') && query('.du-detail-title h3').innerText===title,'technical view');
    checkSize();
    await click('.du-switch button:first-child');
    assert(query('.du-reader h3').textContent===lastTopic,'preserve topic');
    await click('.du-module-heading button');
    assert(!query('.du-manual') && document.activeElement===node,'back to map');
  }
  assert(!calls.length,'unexpected module navigation');
  assert(!query('.du-map [aria-pressed=true]'),'summary');
  await click('.du-details aside button');
  assert(nodes[0].getAttribute('aria-pressed')==='true','start walkthrough');
  await click('.du-close');
  assert(!query('dialog[open]') && document.activeElement===info,'close and restore focus');
  await click('.du-info');
  await click('.du-node:nth-child(2)');
  await click('.du-open');
  assert(!query('dialog[open]') && calls[0][0]==='datasets' && calls[0][1]===query('[data-tour=studio-datasets]'),'open module');
  await click('[data-tour=studio-charts]');
  assert(calls[1][0]==='charts','original card action');

  // Exercise the interactive instance of the same editor against a stub API.
  if(!narrow){
    const writes=[];
    window.fetch=async (url,opts)=>{
      if(opts.method==='POST') writes.push([url,JSON.parse(opts.body)]);
      return Response.json({success:true,data:url.endsWith('connector-capabilities') ? {sqlserver:['test']} : []});
    };
    flushSync(()=>app.render(<Connections/>));
    await wait();
    await click('button[aria-controls=connection-form]');
    const source=name=>all('.connection-catalog-item').find(e=>e.querySelector('strong').textContent===name);
    source('SFTP').click(); await wait();
    assert(query('.cu-preview-fields input:disabled') && !query('.du-sample'),'real preview');
    await click('.connection-catalog-header button');
    source('SQL Server').click(); await wait();
    const form=query('#connection-form');
    assert(form && form.querySelector('input[type=password]') && !form.querySelector('input:disabled'),'live form');
    const values=['Demo','sql.example.org','1433','BI','reader','sample-only','10'];
    const inputs=all('#connection-form .connection-field input');
    assert(inputs.length===values.length && inputs[2].value==='1433','live fields');
    for(const [index,input] of inputs.entries()){
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(input,values[index]);
      input.dispatchEvent(new Event('input',{bubbles:true}));
    }
    await wait();
    await click('#connection-form .connection-form-footer button[type=button]');
    await click('#connection-form button[type=submit]');
    assert(writes.length===2 && writes[0][0].endsWith('/test') && writes[1][0].endsWith('/native-connections'),'test and save');
    assert(writes.every(([,body])=>body.connection_name==='Demo' && body.connector_type==='sqlserver' && body.server_host==='sql.example.org' && body.password==='sample-only'),'live payload');
  }
}
test().then(()=>parent.postMessage('PASS','*')).catch(error=>parent.postMessage(error.message,'*'));
`;
const [bundle] = await build({root, configFile:false, logLevel:'error', define:{
  'process.env.NODE_ENV':'"production"',
  'import.meta.env.VITE_STUDIO_NATIVE_CONNECTIONS_TRIAL':'"YES_LOCAL_ONLY"',
  'import.meta.env.VITE_STUDIO_HISTORICAL_VALIDATION':'"YES_LOCAL_ONLY"',
  'import.meta.env.VITE_STUDIO_DATASET_REFRESH':'"YES_LOCAL_ONLY"',
  'import.meta.env.VITE_STUDIO_FORENSIC_WINDOWS':'"YES_LOCAL_ONLY"',
}, plugins:[{
  name:'guide-fixture', enforce:'pre',
  resolveId(id){if(id===entry)return id;if(id==='../LoginPortal')return '\0static-orb';},
  load(id){if(id===entry)return fixture;if(id==='\0static-orb')return 'export function LoginIdleCore(){return null}';},
}],build:{write:false, lib:{entry, name:'Test', formats:['iife']}}});
const dir=await mkdtemp(join(tmpdir(),'studio-flow-'));
const chrome=process.env.CHROME_BIN || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
try {
  const assets=join(root,'dist/assets');
  const files=(await readdir(assets)).filter(f=>/^(App|index)-.*\.css$/.test(f)).sort().reverse();
  if(files.length!==2) throw Error('Build the dashboard first');
  const styles=await Promise.all(files.map(f=>readFile(join(assets,f),'utf8')));
  await writeFile(join(dir,'page.css'),styles.join('\n'));
  await writeFile(join(dir,'page.js'),bundle.output.find(f=>f.type==='chunk').code);
  const run=async (width,height,lang,theme,view='test')=>{
    const name=[width,lang,view].join('-');
    const page=join(dir,name+'.html');
    // A fixed-size frame avoids Chromium's minimum top-level window width on desktop.
    await writeFile(page,`<!doctype html><body style="margin:0"><output hidden>running</output>
      <script>window.onmessage=e=>document.querySelector('output').textContent=e.data</script>
      <iframe width="${width}" height="${height}" style="border:none;display:block" src="${name}-frame.html?width=${width}&amp;lang=${lang}&amp;view=${view}"></iframe>`);
    await writeFile(join(dir,name+'-frame.html'),`<!doctype html><html lang="${lang}" data-theme="${theme}" data-performance="static"><meta charset="UTF-8"><link rel="stylesheet" href="page.css">
<body style="background:var(--core-bg)"><div class="core-universe-scene"><section class="studio-workspace studio-universe-workspace is-full-page">
<main class="studio-content"></main></section></div><output hidden>running</output><script>window.onerror=msg=>document.querySelector('output').textContent=msg</script><script src="page.js"></script></body></html>`);
    const args=['--headless','--disable-gpu','--disable-background-networking','--no-first-run','--no-default-browser-check',
      '--user-data-dir='+join(dir,name),'--virtual-time-budget=30000','--window-size='+width+','+height,'--dump-dom'];
    if(view!=='test')args.push('--screenshot='+join(process.env.FLOW_SHOTS,name+'.png'));
    const {stdout}=await promisify(execFile)(chrome,[...args,pathToFileURL(page).href],{timeout:40000,maxBuffer:4*1024*1024});
    const result=stdout.match(/<output hidden[^>]*>([^<]*)<\/output>/)?.[1];
    if(result!=='PASS')throw Error(name+' '+(result || 'No result'));
    console.log('PASS',name);
  };
  await run(1366,768,'id','solaris');
  await run(912,720,'en','jec-skywave');
  await run(390,844,'en','jec-skywave');
  await run(320,640,'id','quartz');
  await run(667,375,'id','solaris');
  if(process.env.FLOW_SHOTS) {
    await Promise.all([run(1440,900,'id','solaris','sql'),run(1280,810,'id','solaris','picker'),run(390,844,'id','solaris','sql')]);
    await Promise.all([run(1366,768,'id','solaris','account'),run(1280,800,'en','jec-skywave','save'),run(1280,810,'id','solaris','preview')]);
    await Promise.all([run(1280,810,'id','solaris','bigquery'),run(912,720,'en','jec-skywave','sql'),run(390,844,'id','solaris','picker')]);
    await Promise.all([run(1280,810,'id','solaris','module'),run(1280,810,'id','solaris','component'),run(390,844,'id','solaris','component'),run(1200,735,'en','jec-skywave','module')]);
    await Promise.all([run(1280,810,'id','solaris','map'),run(1200,735,'en','jec-skywave','tech'),run(390,844,'id','solaris','tech'),run(1280,810,'en','solaris','home')]);
  }
} finally { await rm(dir,{recursive:true,force:true,maxRetries:3}); }
