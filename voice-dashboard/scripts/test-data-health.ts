import {healthRows,type HealthSources} from '../src/dataStudio/dataHealth';

const now=Date.now();
const ago=(minutes:number)=>new Date(now-60_000*minutes).toISOString();
const dataset={origin_type:'NATIVE_STORED',dataset_id:'a',dataset_name:'Daily Tracking',connection_id:'x',connection_name:'SQL Server',
  source_schema:'dbo',source_name:'Visits',owner_name:'Data Team',access_mode:'STORED',storage_status:'READY',last_ingested_at:ago(10),row_count:8000};
const stored=[dataset,{...dataset,dataset_id:'b',dataset_name:'Branch summary',refresh_status:'FAILED'},
  {...dataset,dataset_id:'c',dataset_name:'Patient volume',refresh_status:'RUNNING'}];
const ingest=[8000,10000].map((total,i)=>({dataset_id:'a',run_id:String(i),created_at:ago(12+1440*i),finished_at:ago(10+1440*i),
  status:'SUCCEEDED',refresh:{mode:'INCREMENTAL',source_rows:90,prior_rows:80,parquet_rows:total}}));
const plan={schedule_id:'daily',schedule_name:'Daily refresh',enabled:true,target_type:'STORED',target_id:'a',next_run_at:ago(-1400),last_run_at:ago(12)};
const scan={
  id:'a',row_count:8000,state:'done',origin:'custom',checked_at:ago(1),age_days:4,max_days:3,
  target:{version:'demo',revision:1,keys:['HealthcareID','TransactionNo'],date_column:'TransactionDate'},
  columns:['HealthcareID','TransactionNo','SequenceNo','TransactionDate'].map(name=>({name,type:name==='TransactionDate'?'date':'string'})),
  result:{reason:'verified',suggested:['HealthcareID','TransactionNo','SequenceNo'],groups:2,extra:3,null_keys:0,null_dates:0,latest:'2026-12-16'}
} as const;
const fixtures:Record<string,unknown>={
  'native-connections':[],
  'native-connections/dataset-health':[scan],
  'native-connections/dataset-catalog':[{...dataset,dataset_id:'live',origin_type:'NATIVE_DIRECT',dataset_name:'Visit details',access_mode:'DIRECT'}],
  'native-connections/stored-datasets':stored,
  'native-connections/stored-jobs':ingest,
  'native-pipeline-outputs':[{version:1,output_version_id:'out',pipeline_id:'pipe',pipeline_name:'Monthly sales',output_name:'Sales by month',created_at:ago(20),row_count:256,run_id:'etl'}],
  'native-pipeline-drafts/jobs':[{pipeline_id:'pipe',run_id:'etl',status:'SUCCEEDED',created_at:ago(22)}],
  'native-scheduler':[plan],
  'historical-validation/a':null,
  'historical-validation/a/prepare':{},
  'historical-validation/overview':{datasets:[{id:'a',name:'Daily Tracking',state:'unconfigured',can_configure:true},{id:'b',name:'Branch summary',state:'pending',latest_check:ago(22),changes:{added:2,changed:1,removed:0}}]},
};
const requests:string[]=[];
let partial=false;
export function healthFixture(url:string,opts?:RequestInit){
  const path=url.split('/api/studio/')[1];
  if(path?.startsWith('native-connections/dataset-health/a/duplicates?')){
    const params=new URLSearchParams(path.split('?')[1]);
    const group=Number(params.get('group'));
    const rows=group===1?[['001','T100','1','2026-12-16'],['001','T100','2','2026-12-16'],['001','T100','3','2026-12-16']]:
      [['002','T456','1',null],['002','T456','1',null]];
    return Response.json({success:true,data:{group,groups:2,size:rows.length,page:1,pages:1,field_page:1,field_pages:1,
      columns:scan.columns.map(c=>c.name),positions:group===1?[18,25,36]:[100,200],different:[false,false,group===1,false],rows,truncated:false}});
  }
  if(!Object.hasOwn(fixtures,path))return;
  requests.push((opts?.method||'GET')+' '+path);
  if(partial&&path==='native-scheduler')return new Response(null,{status:503});
  return Response.json({success:true,data:fixtures[path]});
}
export async function testHealth(){
  const assert=(ok:unknown,msg:string)=>{if(!ok)throw Error('Health '+msg)};
  const source:HealthSources={items:stored,checked:now,ingest} as HealthSources;
  const all={...source,items:[...stored,...fixtures['native-connections/dataset-catalog'] as any[],
    {dataset_id:'out',pipeline_id:'pipe',dataset_name:'Sales by month',access_mode:'PARQUET',storage_status:'READY',created_at:ago(20)}],
    schedules:[plan],pipelines:fixtures['native-pipeline-drafts/jobs'],forensic:(fixtures['historical-validation/overview'] as any).datasets} as HealthSources;
  const rows=healthRows(all,false);
  assert(rows.map(r=>r.status).join(',')==='failed,watch,running,unknown,ready','sort and classify '+rows.map(r=>r.status));
  assert(rows[0].findings.length===2 && rows[1].findings[0].text.includes('20%'),'review and row drop');
  const state=(patch:Partial<HealthSources>)=>healthRows({...source,...patch,checked:now},true).find(row=>row.id==='a')?.status;
  const jobs=source.ingest!;
  const current=jobs[0];
  const healthy={...source,ingest:[current]};
  assert(state(healthy)==='ready','incremental pull cannot stand in for previous total');
  assert(state({ingest:[current,{...jobs[1],refresh:{...jobs[1].refresh!,decision:'PENDING'}}]})==='ready','pending comparison');
  assert(state({ingest:[{...current,finished_at:ago(14)},jobs[1]]})==='ready','unmatched publication');
  assert(state({ingest:undefined})==='unknown','missing history');
  assert(state({items:[{...source.items.find(x=>x.dataset_id==='a')!,archived:true}]})===undefined,'archive');
  assert(state({...healthy,forensic:all.forensic!.filter(x=>x.state==='pending').map(x=>({...x,id:'a'}))})==='watch','PIC review');
  assert(state({...healthy,schedules:[{...all.schedules![0],next_run_at:ago(15)}]})==='ready','grace period');
  assert(state({...healthy,schedules:[{...all.schedules![0],next_run_at:ago(16)}]})==='watch','overdue');
  assert(state({...healthy,schedules:[{...all.schedules![0],enabled:false}]})==='watch','disabled');
  assert(healthRows({...all,pipelines:[{...all.pipelines![0],status:'FAILED'}]},true).find(r=>r.id==='out')?.status==='failed','ETL failure');
  assert(state({...healthy,quality:null})==='unknown','quality API unavailable');
  const quality=structuredClone([scan]) as unknown as NonNullable<HealthSources['quality']>;
  assert(state({...healthy,quality})==='watch','duplicate key and stale data');
  const q=quality[0];
  q.result!.groups=q.result!.extra=q.result!.null_keys=0;
  assert(state({...healthy,quality})==='watch','old contents with successful publication');
  q.age_days=3;
  assert(state({...healthy,quality})==='ready','freshness threshold');
  q.state='queued';q.result=null;
  assert(state({...healthy,quality})==='running','scan pending');
  q.state='error';
  assert(state({...healthy,quality})==='watch','failed scan');
  const click=async(selector:string)=>{
    const button=document.querySelector<HTMLButtonElement>(selector);
    assert(button,selector);button!.click();await new Promise(resolve=>setTimeout(resolve,550));
  };
  const count=()=>document.querySelectorAll('.dhc-cell').length;
  await click('.studio-command-card--datasets');
  assert(count()===5,'list '+document.querySelector('.datasets-page')?.textContent?.slice(0,300));
  assert(requests.every(p=>p.startsWith('GET ')),'Only metadata should be read');
  if(location.search==='?catalog')return;
  for(const cell of document.querySelectorAll('.dhc-cell')){
    assert(cell.clientWidth>=32 && cell.clientWidth<=44 && cell.textContent==='' && cell.querySelector('svg'),'health icon only');
    assert(cell.getAttribute('aria-label')?.includes('Health Status') && cell.getAttribute('aria-haspopup')==='dialog','accessible status');
    const owner=cell.nextElementSibling!.getBoundingClientRect(),icon=cell.getBoundingClientRect();
    assert(icon.right<=owner.left && icon.top<owner.bottom && icon.bottom>owner.top,'icon beside ownership');
  }
  await click('.datasets-catalog-actions [aria-haspopup="dialog"]');
  assert(document.querySelectorAll('.dhc-guide[open] .dhc-rules [data-health]').length===5,'guide');
  await click('.dhc-guide button');
  const filter=document.querySelector<HTMLSelectElement>('[aria-label="Health Status"]')!;
  filter.value='watch';filter.dispatchEvent(new Event('change',{bubbles:true}));
  await new Promise(resolve=>setTimeout(resolve,200));
  assert(count()===1 && document.querySelector('.dhc-cell')?.getAttribute('aria-description')?.includes('20%'),'health filter');
  await click('.dhc-actions .dhc-all');
  const rowCount=()=>document.querySelectorAll('.dhc-row').length;
  assert(document.querySelector('.dhc-center[open] .dhc-tab') && rowCount()===5,'overview includes datasets outside the catalog filter');
  assert(Array.from(document.querySelectorAll('.dhc-metrics b'),n=>n.textContent).join(',')==='5,1,1,1,1,1','summary counts');
  if(location.search==='?healthall')return;
  await click('.dhc-metrics [data-health="watch"]');
  assert(rowCount()===1 && document.querySelector('.dhc-row')?.textContent?.includes('Daily Tracking'),'filter by status');
  await click('.dhc-row');
  assert(document.querySelector('.dhc-detail h2')?.textContent==='Daily Tracking','overview to detail');
  await click('.dhc-switch .dhc-all');
  assert(rowCount()===1 && document.querySelector('.dhc-metrics [data-health="watch"][aria-pressed="true"]'),'preserve overview filter');
  assert(document.activeElement===document.querySelector('.dhc-row'),'return focus to dataset');
  await click('.dhc-metrics [data-health="all"]');
  const kind=document.querySelector<HTMLSelectElement>('.dhc-filters select')!;
  kind.value='etl';kind.dispatchEvent(new Event('change',{bubbles:true}));
  await new Promise(resolve=>setTimeout(resolve,200));
  assert(rowCount()===1 && document.querySelector('.dhc-row')?.textContent?.includes('Sales by month'),'filter by type');
  await click('.dhc-sync button:last-child');
  assert(count()===1,'preserve catalog filter');
  await click('.dhc-cell');
  assert(document.querySelector('.dhc-detail h2')?.textContent==='Daily Tracking','dataset detail');
  if(location.search==='?health')return;
  await click('.dhc-switch .dhc-all');
  assert(rowCount()===5,'detail to all datasets');
  const search=document.querySelector<HTMLInputElement>('.dhc-filters input')!;
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value')!.set!.call(search,'tracking');
  search.dispatchEvent(new Event('input',{bubbles:true}));
  await new Promise(resolve=>setTimeout(resolve,200));
  assert(rowCount()===1 && document.querySelector('.dhc-row')?.textContent?.includes('Daily Tracking'),'search dataset by name');
  await click('.dhc-row[data-health="watch"]');
  assert(document.querySelector('.dhc-quality')?.textContent?.includes('HealthcareID + TransactionNo'),'health key display');
  await click('.dhc-duplicates');
  assert(document.querySelector('.dup-dialog[open] .is-different th')?.textContent==='SequenceNo','different fields highlighted');
  assert(document.querySelector('.dup-grid thead')?.textContent?.includes('#36'),'physical row numbers');
  if(location.search==='?duplicates')return;
  await click('.dup-line input[type=checkbox]');
  assert(document.querySelectorAll('.dup-grid tbody tr').length===1,'filter differing fields');
  await click('.dup-line input[type=checkbox]');
  await click('.dup-pager button:last-child');
  assert(document.querySelector('.dup-grid thead')?.textContent?.includes('#200')&&!document.querySelector('.dup-grid .is-different'),'next group');
  assert(document.querySelectorAll('.dup-grid em').length===2,'NULL displayed');
  await click('.dup-dialog header button');
  assert(document.querySelector('dialog.dhc[open] .dhc-quality'),'return to health');
  await click('.dhc-settings summary');
  await click('.dhc-settings fieldset label:nth-child(3) input');
  assert(document.querySelectorAll('.dhc-settings input:checked').length===3,'compound key');
  await click('.dhc-settings button');
  assert(requests.includes('POST native-connections/dataset-health'),'save check settings');
  partial=true;
  await click('.dhc-sync button');
  assert(document.querySelector('.dhc [role=alert]')?.textContent?.includes('Scheduler'),'partial coverage');
  partial=false;
  assert(document.querySelectorAll('.dhc-recommendation span').length===3,'verified key visible');
  await click('.dhc-recommendation button');
  assert(document.querySelectorAll('.historical-setup .historical-keys input:checked').length===3,'Forensics prefill');
  assert(document.querySelector<HTMLSelectElement>('.historical-setup select')?.value==='TransactionDate','date prefill');
  assert(document.querySelector<HTMLButtonElement>('.historical-setup .ea-actions button:last-child')?.disabled,'reviewer must be selected');
  assert(!requests.some(p=>p.includes('/prepare')),'no automatic setup');
  await click('.historical-reviewer button');
  fixtures['native-connections/dataset-health']=[{...scan,target:{...scan.target,version:'new-snapshot'}}];
  await click('.historical-setup .ea-actions button:last-child');
  assert(!requests.some(p=>p.includes('/prepare')) && !document.querySelector('.historical-setup') &&
    document.querySelector('.forensics-detail [role=alert]')?.textContent?.includes('Rekomendasi'),'stale version rejected');
  fixtures['native-connections/dataset-health']=[{...scan,target:{...scan.target,refresh_keys:scan.target.keys,refresh_date:'TransactionDate'}}];
  await click('.studio-window-close');
  await click('.studio-command-card--datasets');
  await click('.dhc-cell[data-health="watch"]');
  assert(!document.querySelector('.dhc-recommendation button')&&document.querySelector('.dhc-recommendation')?.textContent?.includes('Incremental Refresh'),'mismatched refresh keys');
  await click('.dhc-sync button:last-child');
  const nextFilter=document.querySelector<HTMLSelectElement>('[aria-label="Health Status"]')!;
  nextFilter.value='failed';nextFilter.dispatchEvent(new Event('change',{bubbles:true}));
  await new Promise(resolve=>setTimeout(resolve,200));
  await click('.dhc-cell');
  await click('.dhc-detail button');
  assert(document.querySelector('.forensics-detail')?.textContent?.includes('Branch summary'),'forensics focus');
  await click('.studio-window-close');
}
