import {CHART_KINDS} from '../src/dataStudio/visualization/chartTypes';
import {type Meta, type Config} from '../src/dataStudio/datasetAnalysis';

const fields=['HealthcareID','TransactionDate','RegistrationNo','ItemID','ResponUnitID','Qty','Amount','TransactionNo','SequenceNo','ChartOfAccountCode','ChartOfAccountName','PatientID','GuarantorID','AgeInYear','IsNewPatient','PatientName','Sex','District','County','City','GuarantorName','ItemName','Sentra','HealthcareName'];
const sample:Meta={total:120,version:'sample',fields:fields.map(name=>({name,type:name==='Amount'?'decimal(18,2)':name==='TransactionDate'?'date':name==='Qty'?'integer':'string'}))};
const requests:Config[]=[];
const branches=['Bandung','Bekasi','Cibubur','Denpasar','Jakarta','Makassar','Medan','Semarang','Solo','Surabaya'];
let saved:any,granted=false,chart:any,chartQueries=0;
export function analyzeFixture(url:string,options?:RequestInit){
  if(url.endsWith('/native-connections/datasets/a/settings')){
    return Response.json({success:true,data:{dataset_name:'Daily Tracking',version:1,archived:false,description:'',history:[]}});
  }
  const ok=(data:unknown)=>Response.json({success:true,data});
  if(url.endsWith('/native-chart-query')&&options?.body&&JSON.parse(String(options.body)).dataset_id==='a'){
    chartQueries++;
    const cfg=JSON.parse(String(options.body));
    if(!cfg.series){
      const n=JSON.stringify(cfg.filters).includes('2026-11-01')?1:2;
      const rows=branches.map((dimension,i)=>({dimension,series:null,value:245000*(i+5)+n*68000}));
      return ok({truncated:false,is_sample:false,rows:cfg.chart_type==='kpi'
        ?[{dimension:'Total',series:null,value:rows.reduce((a,b)=>a+b.value,0)}]:rows});
    }
    return ok({truncated:false,is_sample:false,rows:branches.flatMap((dimension,i)=>[1,2].map(n=>({
      dimension,series:'2026-'+(10+n)+'-01 – 2026-'+(10+n)+'-16',value:245000*(i+5)+n*68000})))});
  }
  if(url.endsWith('/native-charts')&&options?.body){
    chart=JSON.parse(String(options.body));
    return ok({chart_id:'sample-chart'});
  }
  if(!url.includes('/native-connections/analyze/stored/a'))return;
  if(url.endsWith('/saved')){
    const b=JSON.parse(String(options?.body));
    switch(b.action){
      case 'save':saved={id:'mine',mine:true,owner:'Sample',updated:new Date().toISOString(),revision:1,title:b.title,mode:b.view.mode,view:b.view};return ok(saved);
      case 'list':return ok(saved?[saved]:[]);
      case 'open':return ok(saved.view);
      case 'delete':saved=undefined;return ok({});
      case 'grant':case 'revoke':granted=b.action==='grant';
    }
    return ok(granted||b.search?[{name:'Sample User',id:'viewer',shared:granted}]:[]);
  }
  if(!options?.body)return ok(sample);
  const {version,spec}=JSON.parse(String(options.body));
  if(version!=='sample')throw Error('Unpinned dataset');
  requests.push(spec);
  const matched=spec.filters.length?40:120;
  if(spec.mode==='sheet')return ok({mode:'sheet',fields:spec.fields,matched,page:spec.page,pages:Math.ceil(matched/50),
    rows:Array.from({length:Math.min(50,matched)},(_,i)=>spec.fields.map((f:string)=>({
      TransactionDate:'2026-01-'+String(1+i%28).padStart(2,'0'),HealthcareID:'00'+(i%3+1),Amount:String(75000+i*7500),
      HealthcareName:branches[i%10],Qty:'1',RegistrationNo:'REG-'+(31000+i),ResponUnitID:'A0'+i%5,ItemID:'IT-'+(402+i)
    } as Record<string,string>)[f]||'—'))});
  const rowKeys=branches.flatMap(branch=>spec.rows.length>1?[[branch,'Poliklinik'],[branch]]:[[branch]]);
  const amounts=rowKeys.map(([b])=>[0,1,2].map(n=>245000*(branches.indexOf(b)+5)+n*68000));
  const total=amounts.reduce((a,b,i)=>rowKeys[i].length===spec.rows.length?a.map((v,k)=>v+b[k]):a,[0,0,0]);
  if(spec.compare){
    const start=spec.compare.unit==='year'?['2025-01-01','2026-01-01']:spec.compare.unit==='quarter'?['2026-07-01','2026-10-01']:['2026-11-01','2026-12-01'];
    return ok({mode:'pivot',matched,rowKeys:[...rowKeys,[]],columnKeys:start.map(k=>[k]),
      comparison:{windows:start.map(k=>({start:k,end:k.slice(0,8)+'16'})),periods:[...start].reverse(),partial:true},
      cells:[...amounts,total].map(a=>a.slice(1).map(v=>[v.toFixed(2)]))});
  }
  const columnKeys=({year:['2024-01-01','2025-01-01','2026-01-01'],quarter:['2026-01-01','2026-04-01','2026-07-01'],
    month:['2026-01-01','2026-02-01','2026-03-01'],day:['2026-01-01','2026-01-02','2026-01-03']} as Record<string,string[]>)[spec.columns[0].unit].map(d=>[d]);
  return ok({mode:'pivot',matched,rowKeys:[...rowKeys,[]],columnKeys:[...columnKeys,[]],
    cells:[...amounts,total].map(a=>[...a,a.reduce((s,n)=>s+n,0)].map(v=>[v.toFixed(2)]))});
}
export async function testAnalyze(){
  const wait=async(ms=220)=>new Promise(resolve=>setTimeout(resolve,ms));
  const get=(s:string)=>{
    const element=document.querySelector<HTMLElement>(s);
    if(!element)throw Error('Analyze missing '+s);
    return element;
  };
  const click=async(s:string)=>{get(s).click();await wait()};
  const check=(ok:unknown,label:string)=>{if(!ok)throw Error('Analyze '+label)};
  await click('.studio-command-card--datasets');
  const row=Array.from(document.querySelectorAll<HTMLElement>('.datasets-catalog-row')).find(el=>el.textContent?.includes('Daily Tracking'))!;
  row.dispatchEvent(new MouseEvent('dblclick',{bubbles:true}));await wait();
  const performance=document.documentElement.dataset.performance;
  document.documentElement.dataset.performance='static';
  await click('#dataset-tab-analyze');
  if(performance)document.documentElement.dataset.performance=performance;
  else delete document.documentElement.dataset.performance;
  check(document.querySelectorAll('.az-scroll tbody tr').length===50,'sheet');
  if(location.search==='?sheet')return;
  // Scripted clicks lack a trusted user gesture. Exercise the in-tab fallback.
  Object.defineProperty(document,'fullscreenEnabled',{configurable:true,value:false});
  const full='.az-fullscreen';
  const panel=get('.analyze');
  const fits=()=>panel.getBoundingClientRect().width===innerWidth&&panel.getBoundingClientRect().height===innerHeight
    &&get('.az-layout').getBoundingClientRect().bottom<=innerHeight&&get('.az-scroll').clientHeight>innerHeight/2;
  async function expand(){
    const count=requests.length;
    await click(full);
    check(get(full).getAttribute('aria-pressed')==='true'&&fits(),'full viewport '+JSON.stringify([panel.dataset.expanded,innerWidth,innerHeight,panel.getBoundingClientRect(),get(".az-layout").getBoundingClientRect(),get(".az-scroll").clientHeight]));
    check(count===requests.length,'fullscreen triggered a query');
  }
  await click('.az-scroll th button');
  check(requests.at(-1)?.sort?.dir==='asc','sort');
  await click('.az-page button:last-child');
  check(requests.at(-1)?.page===2,'pagination');
  async function togglePanels(){
    const count=requests.length;
    const width=()=>get('.az-result').clientWidth;
    const initial=width();
    const left='.az-panels button:first-child',right='.az-panels button:last-child';
    await click(left);
    check(!get('.az-fields').clientWidth&&width()>initial&&get('.az-settings').clientWidth,'collapse fields');
    await click(right);
    check(!get('.az-settings').clientWidth&&width()>=get('.az-layout').clientWidth-3,'full width');
    await click(left);
    check(get('.az-fields').clientWidth&&width()>initial,'restore fields');
    await click(right);
    check(width()===initial&&requests.length===count,'restore panels without reloading');
  }
  await togglePanels();
  const sheet=get('.az-scroll table');
  await expand();
  await togglePanels();
  check(get('.az-scroll table')===sheet&&requests.at(-1)?.page===2,'keep sheet page');
  await click(full);
  check(panel.dataset.expanded==='false'&&get('.az-scroll table')===sheet,'restore sheet');
  await click('.az-modes button:last-child');
  check(get('.az-pivot').textContent?.includes('2026')&&requests.at(-1)?.values[0].name==='Amount','default pivot');
  if(location.search==='?pivot')return;
  const choose=async(selector:string,value:string)=>{
    const node=get(selector) as HTMLSelectElement;
    node.value=value;
    node.dispatchEvent(new Event('change',{bubbles:true}));await wait();
  };
  const beforePlot=requests.length;
  const plot=get('.az-live').getBoundingClientRect(),grid=get('.az-pivot-body .az-scroll').getBoundingClientRect();
  check(plot.left>=grid.right-1&&Math.abs(plot.top-grid.top)<2&&get('.az-plot svg'),'chart next to pivot');
  const divider='.az-pivot-body [role=separator]';
  const splitKey=async(key:string)=>{
    get(divider).dispatchEvent(new KeyboardEvent('keydown',{key,bubbles:true,cancelable:true}));
    await wait();
  };
  const tableWidth=()=>get('.az-pivot-body .az-scroll').getBoundingClientRect().width;
  await splitKey('ArrowLeft');
  check(Math.abs(tableWidth()-grid.width+10)<1&&get('.az-live').getBoundingClientRect().width>plot.width,'resize pivot with keyboard');
  await splitKey('Home');check(tableWidth()===260,'minimum pivot width');
  await splitKey('End');check(get('.az-live').clientWidth===280,'minimum chart width');
  await splitKey('Enter');check(tableWidth()===grid.width,'reset split width');
  await splitKey('ArrowRight');
  const chosenWidth=tableWidth();
  await choose('.az-live-kind','pie');
  check(get('.az-live-column')&&get('.az-plot .recharts-pie'),'live pie');
  await choose('.az-live-column','0');
  await click('.az-toggle-chart');
  check(!document.querySelector(divider)&&!document.querySelector('.az-live')&&get('.az-pivot-body .az-scroll').clientWidth>grid.width,'hide live chart');
  await click('.az-toggle-chart');
  check(tableWidth()===chosenWidth,'retain split after showing chart');
  check((get('.az-live-column') as HTMLSelectElement).value==='0','restore slice');
  await choose('.az-live-kind','line');
  check(get('.az-plot .recharts-line')&&requests.length===beforePlot&&!chartQueries&&!chart,'chart uses pivot only');
  for(const [unit,label] of [['year','YoY'],['quarter','QoQ'],['month','MoM']]){
    await choose('.az-compare',unit);
    check(get('.az-plot').dataset.kind==='line'&&get('.az-plot').querySelectorAll('.recharts-line').length===2,'chart comparison '+unit);
    check(get('.az-window').textContent?.includes(label)&&get('.az-change').textContent?.includes('%'),'compare '+unit);
  }
  check(tableWidth()===chosenWidth,'retain split across pivot requests');
  get(divider).dispatchEvent(new MouseEvent('dblclick',{bubbles:true}));await wait();
  check(tableWidth()===grid.width,'reset split by double click');
  await choose('.az-live-kind','bar');
  await choose('.az-rank','rank');
  await choose('.az-share','column');
  check(get('.az-position').textContent==='#1'&&get('.az-pivot tbody th').textContent?.includes('Surabaya'),'rank by current');
  check(get('.az-percent').textContent?.includes('%'),'column share');
  check(get('.az-live strong').textContent?.includes('%')&&get('.az-plot .recharts-yAxis').textContent?.startsWith('Surabaya'),'chart shares and ranking');
  check(!chartQueries&&!chart,'no implicit chart request or save');
  if(location.search==='?comparison')return;
  await expand();
  if(location.search==='?analyze-full')return;
  await togglePanels();
  check(get('.az-position').textContent==='#1'&&get('.az-percent').textContent?.includes('%'),'fullscreen pivot settings');
  const input=async(s:string,value:string)=>{
    const node=get(s);
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value')!.set!.call(node,value);
    node.dispatchEvent(new Event('input',{bubbles:true}));await wait(450);
  };
  await choose('.az-live-kind','pie');
  await choose('.az-live-column','0');
  await click('.az-panels button:first-child');
  await splitKey('ArrowLeft');await splitKey('ArrowLeft');
  const savedWidth=tableWidth();
  await click('.az-save');await input('.az-title','Revenue by branch');await click('.az-confirm');
  check(saved.view.ranking==='rank'&&saved.view.share==='column','private save');
  check(saved.view.chart.kind==='pie'&&saved.view.chart.tableRatio<.57&&!saved.view.chart.fieldsOpen,'persist current split');
  await splitKey('Enter');await choose('.az-live-kind','line');
  await click('.az-toggle-chart');await click('.az-panels button:first-child');
  await choose('.az-rank','none');await click('.az-saved');await click('.az-open');
  check(get('.az-position').textContent==='#1','open saved view');
  check(!get('.az-fields').clientWidth&&Math.abs(tableWidth()-savedWidth)<1,'restore width and panel');
  check(get('.az-plot .recharts-pie')&&(get('.az-live-column') as HTMLSelectElement).value==='0','restore kind and slice');
  await choose('.az-live-kind','line');await splitKey('ArrowRight');
  const updatedWidth=tableWidth();
  await click('.az-save');await click('.az-confirm');
  await choose('.az-live-kind','bar');await splitKey('Home');
  await click('.az-saved');await click('.az-open');
  check(get('.az-plot .recharts-line')&&Math.abs(tableWidth()-updatedWidth)<1,'updated analysis layout');
  delete saved.view.chart;
  await click('.az-saved');await click('.az-open');
  check(get(divider).getAttribute('aria-valuenow')==='57'&&get('.az-fields').clientWidth&&get('.az-plot').dataset.kind==='bar','legacy analysis defaults');
  check(!chartQueries&&!chart,'saved analysis never creates a library chart');
  await click('.az-notice button');await input('dialog.az-dialog input[type=search]','Sample');
  await click('.az-entry button');check(granted,'grant');await click('.az-entry button');check(!granted,'revoke');
  await click('.az-dialog .dhc-sync button');
  await click('.az-chart');await wait(480);
  if(location.search==='?analysis-chart')return;
  check((get('.az-kind') as HTMLSelectElement).value==='bar','prefill from live chart');
  check(get('.az-preview').querySelector('svg'),'chart preview');
  const kinds=Array.from((get('.az-kind') as HTMLSelectElement).options,o=>o.value);
  check(kinds.length===CHART_KINDS.length&&CHART_KINDS.every(k=>kinds.includes(k.value)),'Chart Library catalog');
  await choose('.az-kind','pie');
  check((get('.az-slice') as HTMLSelectElement).value==='1'&&get('.az-preview svg'),'pie current period');
  await choose('.az-slice','0');check(get('.az-preview svg'),'pie previous period');
  await choose('.az-kind','kpi');check(get('.az-preview').textContent,'KPI subtotal');
  await choose('.az-kind','progress');check(get('.az-confirm').hasAttribute('disabled'),'require target');
  await input('.az-target','5000000');check(get('.az-preview [role=progressbar]'),'progress target');
  await choose('.az-kind','calendar_combo');check(get('.cl-panel-editor')&&get('.az-confirm').hasAttribute('disabled'),'combined panel setup');
  await choose('.az-kind','filter_dropdown');check(get('.az-preview select'),'filter preview');
  await choose('.az-kind','heatmap');check(get('.az-preview'),'heatmap');
  await choose('.az-kind','grouped');
  await click('.az-confirm');
  check(chart.config.series==='Period'&&chart.config.dataset_kind==='STORED'&&chart.config.filters.length===1,'native comparison chart');
  await click('.az-saved');await click('.az-entry button:last-child');await click('.az-body footer button:last-child');
  check(!saved,'delete private');await click('.az-dialog .dhc-sync button');
  await click('.az-pivot tbody tr:first-child .az-value');
  check(requests.at(-1)?.scope?.some(f=>f.name==='TransactionDate'&&f.value==='2026-11-01'&&f.end==='2026-11-16'),'prior window drill');
  check(requests.at(-1)?.scope?.some(f=>f.name==='HealthcareName'&&f.value==='Surabaya'),'branch scope');
  check(panel.dataset.expanded==='true'&&fits(),'fullscreen drill');
  get(full).dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true,cancelable:true}));
  await wait();
  check(panel.dataset.expanded==='false'&&get('.az-back')&&get('.az-scroll table')!==sheet,'Escape keeps drill');
  await click('.az-back');
  await choose('.az-compare','');
  await choose('.az-rank','none');
  await choose('.az-share','none');
  await click('.az-pivot thead th:nth-child(4) .az-period-link');
  for(const unit of ['quarter','month','day']){
    check(requests.at(-1)?.columns[0].unit===unit,'drill '+unit);
    await click('.az-pivot thead .az-period-link');
  }
  check(requests.at(-1)?.scope?.at(-1)?.value==='2026-01-01'&&get('.az-scroll table').getAttribute('aria-label')==='Datasheet','day to transactions');
  await click('.az-trail button');
  check(!requests.at(-1)?.scope?.length&&requests.at(-1)?.columns[0].unit==='year','restore pivot');
  function drag(field:string,zone:string){
    const dataTransfer=new DataTransfer();
    get('[data-field="'+field+'"]').dispatchEvent(new DragEvent('dragstart',{dataTransfer,bubbles:true}));
    get('[data-zone="'+zone+'"]').dispatchEvent(new DragEvent('drop',{dataTransfer,bubbles:true,cancelable:true}));
  }
  const priorCount=requests.length;
  drag('Sentra','rows');await wait(850);
  check(requests.length===priorCount+1&&get('.az-live>small').textContent?.includes('Sentra'),'auto apply new pivot axis');
  check(requests.at(-1)?.rows[1]?.name==='Sentra'&&get('.az-pivot').textContent?.includes('Subtotal'),'drag and drop');
  await click('.az-options label input');
  check(!get('.az-pivot').textContent?.includes('Subtotal'),'toggle subtotals');
  drag('HealthcareName','filters');await wait();
  const field=get('.az-filter input');
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value')!.set!.call(field,'Solo');
  field.dispatchEvent(new Event('input',{bubbles:true}));await wait(850);
  check(requests.length===priorCount+2&&get('.az-plot svg')&&get('.az-total').textContent?.includes('40 / 120'),'auto apply pivot filter once');
  await click('.az-modes button');
  check(requests.at(-1)?.filters[0].value==='Solo'&&get('.az-total').textContent?.includes('40 / 120'),'shared filter');
  await expand();await click(full);
  Reflect.deleteProperty(document,'fullscreenEnabled');
  check((get('.az-filter input') as HTMLInputElement).value==='Solo','fullscreen keeps filters');
  const select=get('[data-zone="filters"] .az-add select') as HTMLSelectElement;
  select.value='1';
  select.dispatchEvent(new Event('change',{bubbles:true}));await wait();
  const year=get('.az-filter input[placeholder="YYYY"]');
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value')!.set!.call(year,'2026');
  year.dispatchEvent(new Event('input',{bubbles:true}));await wait();
  await click('.az-apply');
  check(requests.at(-1)?.filters[1].op==='year'&&requests.at(-1)?.filters[1].value==='2026','calendar filter');
  await click('.dataset-details-header button');
  await click('.studio-window-close');
  await wait(500);
}
