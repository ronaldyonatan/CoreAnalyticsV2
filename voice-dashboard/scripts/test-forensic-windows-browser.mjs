// Exercise the real panel in isolated Chrome with a deterministic in-memory API.
import { build } from 'vite';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const root=resolve(import.meta.dirname,'..');
const entry=join(root,'scripts','window-fixture.jsx');
const fixture=`
import React from 'react';
import {createRoot} from 'react-dom/client';
import Panel from '../src/dataStudio/ForensicWindows';
import '../src/dataStudio/historical-validation.css';
const root=createRoot(document.querySelector('main'));
const result=document.querySelector('pre');
const status={generation:5,state:'ready',enabled:true,grace_days:0,can_manage:true,supported:true,busy:false,latest:{},
  next_weekly:'2026-12-19T19:00:00Z'};
let requests=0,first=true;
const load=async (_,body)=>{
  if(body?.action==='weekly'&&first){first=false;throw Error('WINDOW_BUSY');}
  if(body?.action==='weekly'){
    requests++;
    status.busy=true;
    status.latest.weekly={stage:'reading',total:13,completed:2,source_rows:678,manual:true,
      scheduled_for:'2026-12-19T19:00:00Z',updated_at:'2026-12-19T19:01:00Z'};
  }
  return structuredClone(status);
};
const show=()=>root.render(<Panel url="fixture" generation={5} load={load} refresh={()=>{}}/>);
const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const check=(value,reason)=>{if(!value)throw Error(reason)};
const query=s=>document.querySelector(s);
async function run(){
  show();await sleep(250);
  const buttons=()=>document.querySelectorAll('.fw-title button');
  check(buttons().length===1 && document.body.innerText.includes('Datasets → History') && document.body.innerText.includes('20 Des'),'dates');
  buttons()[0].click();await sleep(100);
  check(query('[role=alert]')?.innerText.includes('sedang diproses'),'action error cleared too soon');
  buttons()[0].click();await sleep(100);
  check(query('progress')?.value===2 && query('progress').max===13 && document.body.innerText.includes('Februari 2026'),'period and progress');
  buttons()[0].click();
  check(requests===1 && [...buttons()].every(b=>b.disabled),'repeated run');
  status.busy=false;status.state='pending';status.latest.weekly.stage='pending';
  await sleep(4300);
  check(!query('progress') && document.body.innerText.includes('Menunggu keputusan PIC') && [...buttons()].every(b=>!b.disabled),'pending should allow incremental refresh');
  check(['Data terbaru tetap diperbarui','678 baris dari sumber','Jeda 0 hari'].every(t=>document.body.innerText.includes(t)),'status and review period');
  check(query('main').scrollWidth<=query('main').clientWidth,'layout overflow');
  result.innerText='PASS';
}
run().catch(e=>result.innerText=e.message);
`;
const [bundle]=await build({root,configFile:false,logLevel:'error',define:{'process.env.NODE_ENV':'"production"'},
  plugins:[{name:'fixture',resolveId:id=>id===entry?id:null,load:id=>id===entry?fixture:null}],
  build:{write:false,lib:{entry,name:'Fixture',formats:['iife']}}});
const dir=await mkdtemp(join(tmpdir(),'forensics-browser-'));
try {
  const css=bundle.output.find(f=>f.fileName.endsWith('.css')).source;
  await writeFile(join(dir,'test.js'),bundle.output.find(f=>f.type==='chunk').code);
  const page=join(dir,'test.html');
  await writeFile(page,'<!doctype html><meta charset="UTF-8"><style>'+css+'</style><main class="historical-validation" style="width:320px"></main><pre>running</pre><script>window.onerror=msg=>document.querySelector("pre").innerText=msg</script><script src="test.js"></script>');
  const browser=process.env.CHROME_BIN || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
  const {stdout}=await promisify(execFile)(browser,['--headless','--disable-gpu','--disable-background-networking','--no-first-run',
    '--no-default-browser-check','--user-data-dir='+join(dir,'profile'),'--virtual-time-budget=8000','--dump-dom',pathToFileURL(page).href],{timeout:45000});
  const result=stdout.match(/<pre>([^<]*)<\/pre>/)?.[1];
  if(result!=='PASS')throw Error(result || 'Missing browser result');
  console.log('PASS Forensics panel, WIB, weekly progress, polling, duplicate prevention, pending review and compact layout');
} finally {
  await rm(dir,{recursive:true,force:true,maxRetries:3});
}
