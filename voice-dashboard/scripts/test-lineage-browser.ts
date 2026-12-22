let active=false;
const kpi={id:'sales',year:2026,name:'Pertumbuhan pendapatan',activities:[{id:'rkat',year:2026,name:'Perencanaan cabang'}]};
const meta={fields:['Amount','Qty','TransactionDate'],kpiAccess:true,manage:true,choices:[kpi],links:[{...kpi,field:'Amount'}],analyses:[]};
const deck={id:'deck',name:'Kuartal per cabang',version:2,latest:true,meetings:[{id:'meeting',name:'Evaluasi cabang'}],
  charts:[{chart:'Amount',slide:3}],filters:{}};
const fixtures:Record<string,unknown>={
  'native-connections/stored-datasets/a/sql-query':{query:'select Qty, TransactionDate from Example',version:1,connection_id:'x'},
  'native-connections/x/sql-query-preview':{columns:['Qty','TransactionDate'],rows:[],has_more:false},
  'native-pipeline-drafts':[{pipeline_id:'pipe'}],
  'native-pipeline-drafts/pipe':{pipeline_id:'pipe',pipeline_name:'Monthly sales',version:1,
    document:{nodes:[{id:'source',data:{label:'Input Dataset',datasetId:'a'}}],edges:[]}},
  'native-charts':['Amount','Qty'].map((measure,i)=>({chart_id:measure,name:i?'Volume':'Pendapatan bulanan',version:1,
    config:{dataset_id:'a',measure,aggregation:'sum',dimension:'TransactionDate',chart_type:'column'}})),
  'native-designer/dashboards':[{dashboard_id:'report'}],
  'native-designer/dashboards/folder':[],
  'native-designer/dashboards/report':{name:'Dashboard Daily Tracking',version:4,document:{cards:[{id:'card',chart_id:'Amount',title:'Total'}]}},
  'native-connections/lineage/references':{designer:true,meetings:true,decks:[deck]},
  'native-connections/lineage/stored/a':meta,
  'native-connections/lineage/etl/out':{...meta,links:[]},
  'native-connections/stored-datasets/a/refresh-settings':{mode:'INCREMENTAL',date_column:'TransactionDate',days:3,keys:[]}
};
if(location.search.startsWith('?lineage-large')){
  const names=['Pendapatan per cabang','Volume layanan','Kunjungan bulanan','Asuransi','Komposisi pendapatan','Pertumbuhan YoY','Realisasi bulanan','Tren pendapatan',
    'Layanan teratas','Jumlah pasien','Profil pasien','Kontribusi layanan','Kinerja regional','Realisasi harian','Kunjungan per cabang','Ringkasan kuartal'];
  fixtures['native-charts']=names.map((name,i)=>({chart_id:String(i),name,version:2,config:{dataset_id:'a',dimension:'TransactionDate',
    measure:i%2?'Qty':'Amount',aggregation:'sum',chart_type:'column'}}));
  fixtures['native-designer/dashboards/report']={name:'Dashboard Daily Tracking',version:4,
    document:{cards:names.slice(0,12).map((title,i)=>({id:'card'+i,chart_id:String(i),title}))}};
  fixtures['native-connections/lineage/references']={designer:true,meetings:true,decks:[deck,{...deck,id:'annual',name:'Evaluasi tahunan',meetings:[]}]
    .map((d,i)=>({...d,charts:[1,4,6,9].map(num=>({chart:String(num+i),slide:num}))}))};
}
export function lineageFixture(url:string){
  if(!active)return;
  const path=url.split('/api/studio/')[1];
  if(path in fixtures)return Response.json({success:true,data:fixtures[path]});
}
export async function testLineage(){
  active=true;
  const wait=async(ms=270)=>new Promise(resolve=>setTimeout(resolve,ms));
  const get=(s:string)=>{const el=document.querySelector<HTMLElement>(s);if(!el)throw Error('Lineage missing '+s);return el};
  const click=async(s:string)=>{get(s).click();await wait()};
  const check=(ok:unknown,msg:string)=>{if(!ok)throw Error('Lineage '+msg)};
  await click('.studio-command-card--datasets');
  const row=Array.from(document.querySelectorAll<HTMLElement>('.datasets-catalog-row')).find(el=>el.textContent?.includes('Daily Tracking'))!;
  row.dispatchEvent(new MouseEvent('dblclick',{bubbles:true}));await wait();
  const performance=document.documentElement.dataset.performance;
  document.documentElement.dataset.performance='static';
  await click('#dataset-tab-lineage');
  if(performance)document.documentElement.dataset.performance=performance;
  else delete document.documentElement.dataset.performance;
  for(let i=0;i<40&&!document.querySelector('.impact select');i++)await wait(100);
  check(!!document.querySelector('.impact select'),'No fields '+document.querySelector('.impact')?.textContent?.slice(0,175));
  // The folder opens with a scale transition. Measure screen coordinates only after it settles.
  const canvas=get('.lf-stage');
  for(let i=0;i<25&&Math.abs(canvas.getBoundingClientRect().width-canvas.clientWidth)>1;i++)await wait(100);
  await wait(300);
  const fit=()=>{
    const canvas=get('.lf-stage').getBoundingClientRect();
    const nodes=Array.from(document.querySelectorAll('.lf-node'),n=>n.getBoundingClientRect());
    check(nodes.length>5&&nodes.every(n=>n.left>=canvas.left&&n.top>=canvas.top&&n.right<=canvas.right&&n.bottom<=canvas.bottom),'fit all nodes');
    check(!nodes.some((a,i)=>nodes.slice(i+1).some(b=>a.left<b.right&&b.left<a.right&&a.top<b.bottom&&b.top<a.bottom)),'overlap');
    check(document.querySelectorAll('.lf-line').length>=nodes.length-1,'missing links');
  };
  // Programmatic clicks have no trusted activation. Exercise the viewport fallback.
  Object.defineProperty(document,'fullscreenEnabled',{configurable:true,value:false});
  const isCompact=()=>get('.lf-compact').matches(':disabled')&&!get('.lf-expand').matches(':disabled')&&
    !document.querySelector('.lf-node[data-kind=meeting]')&&!!document.querySelector('.lf-disclosure small');
  const rootCard='.lf-node[data-root=true]';
  const testDetailDrag=async()=>{
    const handle=get('.lf-detail-grip');
    const area=get('.lf-detail-layer').getBoundingClientRect();
    const rect=()=>get('.lf-main .impact-detail').getBoundingClientRect();
    const start=rect(),bar=handle.getBoundingClientRect();
    const x=bar.left+20,y=bar.top+15;
    const dx=(area.left+area.right-start.left-start.right)/2;
    const dy=(area.top+area.bottom-start.top-start.bottom)/2;
    Object.defineProperty(handle,'setPointerCapture',{configurable:true,value:()=>{}});
    const pointer=(type:string,offsetX:number,offsetY:number)=>handle.dispatchEvent(new PointerEvent(type,
      {bubbles:true,isPrimary:true,pointerId:3,clientX:x+offsetX,clientY:y+offsetY,button:0}));
    pointer('pointerdown',0,0);
    pointer('pointermove',dx,dy);await wait();
    check(Math.abs(rect().left-start.left-dx)<1&&Math.abs(rect().top-start.top-dy)<1,'drag inspector to centre');
    pointer('pointermove',2000,2000);await wait();
    check(Math.abs(rect().right-area.right)<1&&Math.abs(rect().bottom-area.bottom)<1,'inspector drag bounds');
    pointer('pointermove',dx,dy);
    pointer('pointerup',dx,dy);await wait();
    Reflect.deleteProperty(handle,'setPointerCapture');
    const body=get('.lf-detail-body'),top=handle.getBoundingClientRect().top;
    body.scrollTop=body.scrollHeight;
    check(handle.getBoundingClientRect().top===top,'detail header moved with content');
    return rect();
  };
  const checkDetails=async()=>{
    const positions=()=>Array.from(document.querySelectorAll('.lf-node'),el=>{
      const rect=el.getBoundingClientRect();
      return [rect.x,rect.y,rect.width,rect.height];
    });
    const before=positions(),zoom=get('.lf-zoom output').textContent;
    let moved:DOMRect|undefined;
    for(const selector of [rootCard,'.lf-node[data-kind=metric]','.lf-close',rootCard,rootCard]){
      await click(selector);
      if(!moved)moved=await testDetailDrag();
      else if(selector==='.lf-node[data-kind=metric]'){
        const rect=get('.lf-main .impact-detail').getBoundingClientRect();
        check(Math.abs(rect.left-moved.left)<1&&Math.abs(rect.top-moved.top)<1,'detail position changed on selection');
        await click('.lf-detail-reset');
      }
      const current=positions();
      check(get('.lf-zoom output').textContent===zoom&&current.length===before.length&&
        current.every((rect,i)=>rect.every((v,j)=>Math.abs(v-before[i][j])<.5)),'detail moved diagram '+selector);
      const detail=document.querySelector('.lf-main .impact-detail');
      const selected=document.querySelector('.lf-node[aria-pressed=true]');
      check(!!detail===!!selected,'selection and inspector out of sync');
      if(!detail||!selected)continue;
      const panel=detail.getBoundingClientRect(),card=selected.getBoundingClientRect();
      const close=get('.lf-close').getBoundingClientRect();
      check(document.elementFromPoint(close.left+close.width/2,close.top+close.height/2)?.closest('.lf-close'),
        'detail close button blocked');
      const cx=card.left+card.width/2,cy=card.top+card.height/2;
      if(!document.querySelector('.lf-detail-reset'))
        check(cx<panel.left||cx>panel.right||cy<panel.top||cy>panel.bottom,'automatic detail hides selected card');
      check(panel.bottom<=get('.lf-tools').getBoundingClientRect().top,'detail covers zoom tools');
    }
    check(!document.querySelector('.lf-main .impact-detail'),'click again to close detail');
  };
  const checkFold=async(button:string,anchor=rootCard)=>{
    const before=get(anchor).getBoundingClientRect(),zoom=get('.lf-zoom output').textContent;
    const count=document.querySelectorAll('.lf-node').length;
    await click(button);
    const after=get(anchor).getBoundingClientRect();
    check(document.querySelectorAll('.lf-node').length!==count,'no change '+button);
    check(zoom===get('.lf-zoom output').textContent&&Math.abs(before.width-after.width)<.1,
      'zoom changed '+button);
    check(Math.abs(before.left-after.left)<1&&Math.abs(before.top+before.height/2-after.top-after.height/2)<1,
      'card moved '+button);
  };
  check(isCompact(),'default compact view');
  if(location.search.startsWith('?lineage-large')){
    await click('.lf-full');fit();
    check(isCompact()&&get('.lf-group').textContent?.includes('16 Metrik'),'initial grouping');
    await checkFold('.lf-group');
    await checkFold('.lf-compact');
    if(location.search==='?lineage-large')await checkFold('.lf-expand');
    await click('.lf-fit');fit();
    return;
  }
  check(get('.impact-alert').textContent?.includes('2 Grafik'),'initial totals');
  fit();
  await checkDetails();
  const testCamera=async()=>{
    const stage=get('.lf-stage'),box=stage.getBoundingClientRect();
    const plane=()=>get('.lf-plane').getBoundingClientRect();
    const before=plane(),clientX=box.left+box.width*.7,clientY=box.top+box.height*.35;
    const wheel=async(deltaY:number)=>{
      const event=new WheelEvent('wheel',{clientX,clientY,deltaY,bubbles:true,cancelable:true});
      stage.dispatchEvent(event);
      check(event.defaultPrevented,'wheel scroll escaped canvas');
      await wait(240);
    };
    await wheel(-120);
    const after=plane(),factor=after.width/before.width;
    check(factor>1&&Math.abs(clientX-after.left-(clientX-before.left)*factor)<2&&
      Math.abs(clientY-after.top-(clientY-before.top)*factor)<2,'zoom around pointer');
    await wheel(120);
    check(Math.abs(plane().width-before.width)<1,'zoom out');
    // Synthetic pointer events have no active device in the browser.
    const card=get('.lf-node[data-root=true]');
    Object.defineProperty(card,'setPointerCapture',{configurable:true,value:()=>{}});
    const pointer=(type:string,x:number,y:number)=>card.dispatchEvent(new PointerEvent(type,
      {bubbles:true,pointerId:2,clientX:x,clientY:y,button:0}));
    pointer('pointerdown',100,100);
    pointer('pointermove',161,73);
    pointer('pointerup',161,73);
    card.dispatchEvent(new MouseEvent('click',{bubbles:true,detail:1}));
    Reflect.deleteProperty(card,'setPointerCapture');
    await wait(100);
    check(Math.abs(plane().left-before.left-61)<1&&Math.abs(plane().top-before.top+27)<1&&
      !document.querySelector('.impact-detail'),'drag card without opening detail');
    await wheel(-180);
    await checkDetails();
    for(let i=0;i<2;i++){
      await checkFold('.lf-branch[data-kind=metric]','.lf-node[data-kind=metric]');
      await checkFold('.lf-branch[data-root=true][data-side=in]');
    }
    await checkDetails();
    await click('.lf-fit');
    check(Math.abs(plane().left-before.left)<1&&Math.abs(plane().top-before.top)<1,'centre camera');
    fit();
  };
  await testCamera();
  const firstCount=document.querySelectorAll('.lf-node').length;
  await checkFold('.lf-branch[data-kind=metric]','.lf-node[data-kind=metric]');
  await click('.lf-node[data-kind=chart]');
  await click('.lf-full');
  check(document.querySelectorAll('.lf-node').length===firstCount+1&&!!get('.impact-detail'),'keep manual expansion');
  await click('.lf-full');
  await click('.lf-close');
  await click('.lf-expand');
  check(!!get('.lf-node[data-kind=meeting]'),'expand after initial compact');
  document.documentElement.dataset.performance='static';
  await click('#dataset-tab-overview');
  await click('#dataset-tab-lineage');
  if(performance)document.documentElement.dataset.performance=performance;
  else delete document.documentElement.dataset.performance;
  check(isCompact()&&document.querySelectorAll('.lf-node').length===firstCount,'reopen compact');
  const field=get('.impact select') as HTMLSelectElement;
  field.value='Amount';field.dispatchEvent(new Event('change',{bubbles:true}));await wait();
  check(get('.impact-alert').textContent?.includes('1 Grafik · 1 Dashboard · 1 Presentasi · 1 KPI'),'filtered totals');
  await click('.lf-full');
  const bounds=get('.impact').getBoundingClientRect();
  check(bounds.width===innerWidth&&bounds.height===innerHeight&&field.value==='Amount','full screen or field reset');
  fit();
  if(location.search==='?lineage-full')return;
  const count=()=>document.querySelectorAll('.lf-node').length;
  const original=count();
  const summary=get('.impact-alert').textContent;
  const chart='.lf-branch[data-kind=chart]';
  const metric='.lf-branch[data-kind=metric]';
  const rootIn='.lf-branch[data-root=true][data-side=in]';
  const rootOut='.lf-branch[data-root=true][data-side=out]';
  await click('.lf-node[data-kind=deck]');
  await checkFold(chart,'.lf-node[data-kind=chart]');
  check(!document.querySelector('.impact-detail,.lf-node[data-kind=deck],.lf-node[data-kind=meeting]')&&
    !!document.querySelector('.lf-node[data-kind=kpi]')&&get(chart).getAttribute('aria-expanded')==='false','collapse selected descendant');
  await click(metric);await click(metric);
  check(get(chart).getAttribute('aria-expanded')==='false','nested fold preserved');
  await click(rootIn);
  check(!document.querySelector('.lf-node[data-kind=connection]')&&!!document.querySelector('.lf-node[data-kind=chart]'),'sources only');
  await checkFold(rootOut);
  check(count()===1&&get('.impact-alert').textContent===summary,'both sides hidden, unchanged impact totals');
  await checkFold('.lf-expand');
  check(count()===original,'expand all');
  await checkFold('.lf-compact');
  check(count()<original&&!!document.querySelector('.lf-node[data-kind=metric]'),'one layer');
  await click(metric);
  check(!!document.querySelector('.lf-node[data-kind=chart]')&&!document.querySelector('.lf-node[data-kind=deck]'),'expand one layer');
  await click('.lf-expand');
  check(count()===original&&get('.impact').dataset.full==='true','reset branches in full screen');
  await click('.lf-fit');
  const initial=get('.lf-tools output').textContent;
  await testCamera();
  await click('.lf-tools [aria-label=Perbesar]');
  check(get('.lf-tools output').textContent!==initial,'zoom');
  await click('.lf-tools [aria-label=Perkecil]');
  check(get('.lf-tools output').textContent===initial,'zoom out button');
  await click('.lf-fit');
  fit();
  await click('.lf-full');
  check(field.value==='Amount'&&get('.impact').dataset.full==='false','exit');
  const deckButton=Array.from(document.querySelectorAll<HTMLElement>('.impact-node')).find(n=>n.textContent?.includes(deck.name));
  deckButton?.click();await wait();
  check(get('.impact-detail').textContent?.includes('Slide 3')&&get('.impact-detail').textContent?.includes('Evaluasi cabang'),'version and meeting');
  if(location.search==='?lineage')return;
  await click('.lf-close');
  await click('.lf-node[data-root=true]');
  check(get('.impact-detail').textContent?.includes('SQL Server'),'dataset inputs');
  await click('.lf-close');
  const kind=get('select[aria-label="Jenis objek"]') as HTMLSelectElement;
  kind.value='meeting';kind.dispatchEvent(new Event('change',{bubbles:true}));await wait();
  check(!!document.querySelector('.lf-node[data-kind=deck]')&&!document.querySelector('.lf-node[data-kind=kpi]'),'filter preserves path');
  await click('.lf-mode button:last-child');
  check(get('.impact-list').textContent?.includes('Evaluasi cabang'),'switch to list');
  await click('.dataset-details-header button');
  await click('.studio-window-close');await wait(500);
  active=false;
}

export async function testLineageWarnings(query:()=>void,archive:()=>void,pipeline:()=>void,chart:()=>void){
  active=true;
  const wait=()=>new Promise(resolve=>setTimeout(resolve,400));
  query();await wait();
  document.querySelector<HTMLElement>('.dataset-overview-panel .datasets-action')!.click();await wait();
  document.querySelector<HTMLElement>('.sql-workbench-run button')!.click();await wait();
  if(document.querySelector<HTMLSelectElement>('.impact select')?.value!=='Amount'||
    !document.querySelector('.impact-alert')?.textContent?.includes('Kolom tidak ditemukan'))throw Error('No removed column warning');
  archive();await wait();
  const dialog=document.querySelector('dialog[open]');
  if(!dialog?.querySelector('.impact-alert')?.textContent?.includes('2 Grafik')||
    !dialog.querySelector<HTMLButtonElement>('button[type=submit]')?.disabled)throw Error('Archive confirmation or impact missing');
  pipeline();await wait();
  if(!document.querySelector('.impact-dialog .impact-alert')?.textContent?.includes('1 Dataset')||
    document.querySelector<HTMLButtonElement>('.impact-dialog-bar:last-child button')?.disabled)throw Error('Pipeline impact missing');
  chart();await wait();
  if(!document.querySelector('.impact-dialog .impact-alert')?.textContent?.includes('1 Dashboard · 1 Presentasi'))throw Error('Chart impact missing');
  active=false;
}
