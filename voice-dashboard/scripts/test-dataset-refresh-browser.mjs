// Exercise the real panel in isolated Chrome with a deterministic in-memory API.
import { build } from 'vite';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const root=resolve(import.meta.dirname,'..');
const entry=join(root,'scripts','history-fixture.jsx');
const fixture=`
import React from 'react';
import {createRoot} from 'react-dom/client';
import History from '../src/dataStudio/DatasetHistory';
import '../src/dataStudio/datasets-scheduler.css';
const root=createRoot(document.querySelector('main'));
const result=document.querySelector('pre');
const dataset={dataset_id:'fixture',dataset_name:'Demo',access_mode:'STORED',origin_type:'NATIVE_STORED',storage_status:'READY'};
const run={dataset_id:'fixture',run_id:'run',status:'SUCCEEDED',trigger_type:'SCHEDULED',created_at:'2026-12-16T01:00:00Z',
  refresh:{mode:'INCREMENTAL',origin:'DATASET',date_column:'TransactionDate',start:'2026-12-14',end:'2026-12-16',
  days:3,source_rows:18932,parquet_rows:5618624,prior_rows:17600,completed:1,total:1}};
const schedule={target_id:'fixture',target_type:'STORED',schedule_name:'Harian',schedule_id:'sch',enabled:true,
  frequency:'DAILY',time_of_day:'01:00',next_run_at:'2026-12-16T18:00:00Z'};
const cfg={mode:'INCREMENTAL',revision:1,days:3,date_column:'TransactionDate',keys:['id'],can_edit:true,protected:false,
  supported:true,columns:[{name:'TransactionDate',type:'date'},{name:'id',type:'long'}]};
const posts=[];
window.fetch=async(url,options={})=>{
  let data=[];
  if(options.method==='POST')posts.push({url,body:JSON.parse(options.body)});
  if(url.endsWith('/refresh-settings')){
    if(options.method==='POST')Object.assign(cfg,JSON.parse(options.body),{revision:2});
    data=cfg;
  }else if(url.endsWith('/stored-jobs'))data=[run];
  else if(url.endsWith('/stored-jobs/run'))data=run;
  else if(url.endsWith('/native-scheduler'))data=[schedule];
  return new Response(JSON.stringify({success:true,data}));
};
const wait=()=>new Promise(resolve=>setTimeout(resolve,300));
function check(ok,why){if(!ok)throw Error(why+' '+document.querySelector('main').innerText.slice(0,450));}
const query=s=>document.querySelector(s);
const button=s=>[...document.querySelectorAll('button')].find(b=>b.textContent.trim()===s);
async function click(s){const b=button(s);check(b&&!b.disabled,s);b.click();await wait();}
async function test(){
  root.render(<History dataset={dataset} onNativeRefresh={async()=>{}}/>);await wait();
  check(['Incremental · 3 hari','Harian · 01:00 WIB','18.932','5.618.624','14 Des 2026','16 Des 2026','Scheduled'].every(t=>document.body.innerText.includes(t)),'table');
  await click('Detail');
  check(query('.ds-pull')?.textContent.includes('17.600') && query('.ds-pull')?.textContent.includes('TransactionDate'),'detail');
  await click('Tutup');
  run.status='RUNNING';run.refresh.parquet_rows=null;
  query('[aria-label="Muat ulang riwayat"]').click();await wait();
  await click('Detail');
  check(query('.ds-pull progress') && query('.ds-pull').textContent.includes('Menggabungkan'),'progress');
  run.status='SUCCEEDED';run.refresh.parquet_rows=5618624;run.refresh.decision='PENDING';
  query('[aria-label="Muat ulang riwayat"]').click();await wait();
  check(!query('.ds-pull progress') && query('.ds-pull').textContent.includes('5.618.624') && query('.ds-pull').textContent.includes('ditahan'),'live update');
  await click('Tutup');
  await click('Atur penarikan');
  check(query('.ds-pull-keys') && button('Penarikan data').getAttribute('aria-pressed')==='true','editor');
  const days=query('.ds-pull-editor input[type=number]');
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(days,'7');
  days.dispatchEvent(new Event('input',{bubbles:true}));await wait();
  await click('Simpan penarikan');
  check(posts.length===1 && posts[0].url.endsWith('/refresh-settings') && posts[0].body.days===7 && posts[0].body.keys[0]==='id','isolated save');
  await click('Tutup');
  check(document.body.innerText.includes('Incremental · 7 hari') && document.body.innerText.includes('14 Des 2026'),'old period');
  cfg.protected=true;cfg.protected_date='TransactionDate';cfg.protected_keys=['id'];
  await click('Edit jadwal');
  check(button('Simpan jadwal')?.disabled,'active time');
  await click('Penarikan data');
  check(query('.ds-pull-editor input[type=number]')?.value==='7' && !query('.ds-pull-keys') && query('.ds-pull-editor select:nth-of-type(1)'),'protection');
  result.innerText='PASS';
}
test().catch(e=>result.innerText=e.message);
`;
const [bundle]=await build({root,configFile:false,logLevel:'error',define:{...{"import.meta.env.VITE_STUDIO_DATASET_REFRESH":"\"YES_LOCAL_ONLY\"","import.meta.env.VITE_STUDIO_NATIVE_SCHEDULER":"\"YES_LOCAL_ONLY\"","import.meta.env.VITE_STUDIO_NATIVE_CONNECTIONS_TRIAL":"\"YES_LOCAL_ONLY\"","import.meta.env.VITE_STUDIO_NATIVE_PIPELINE_DIRECT":"\"YES_LOCAL_ONLY\"","import.meta.env.VITE_STUDIO_PROVIDER":"\"postgres\""},'process.env.NODE_ENV':'"production"'},
  plugins:[{name:'fixture',resolveId:id=>id===entry?id:null,load:id=>id===entry?fixture:null}],
  build:{write:false,lib:{entry,name:'Fixture',formats:['iife']}}});
const dir=await mkdtemp(join(tmpdir(),'history-browser-'));
try {
  const css=bundle.output.find(f=>f.fileName.endsWith('.css')).source;
  await writeFile(join(dir,'test.js'),bundle.output.find(f=>f.type==='chunk').code);
  const page=join(dir,'test.html');
  await writeFile(page,'<!doctype html><meta charset="UTF-8"><style>'+css+'</style><main style="width:100%"></main><pre>running</pre><script>window.onerror=msg=>document.querySelector("pre").innerText=msg</script><script src="test.js"></script>');
  const browser=process.env.CHROME_BIN || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
  const {stdout}=await promisify(execFile)(browser,['--headless','--disable-gpu','--disable-background-networking','--no-first-run',
    '--no-default-browser-check','--user-data-dir='+join(dir,'profile'),'--virtual-time-budget=8000','--dump-dom',pathToFileURL(page).href],{timeout:45000});
  const result=stdout.match(/<pre>([^<]*)<\/pre>/)?.[1];
  if(result!=='PASS')throw Error(result || 'Missing browser result');
  console.log('PASS dataset History, source and output counts, active schedule, saved days and protected keys');
} finally {
  await rm(dir,{recursive:true,force:true,maxRetries:3});
}
