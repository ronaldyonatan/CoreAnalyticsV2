import React from 'react';
import { createRoot } from 'react-dom/client';
import { ThemeProvider } from '../src/theme/ThemeContext';
import LobbyDashboardCatalog from '../src/lobby/LobbyDashboardCatalog';
import DashboardDesigner from '../src/dataStudio/DashboardDesigner';
import type { LoadedDashboard } from '../src/dataStudio/dashboardPersistence';
import type { ChartConfig } from '../src/dataStudio/visualization/chartTypes';
import DashboardCatalog from '../src/dataStudio/DashboardCatalog';
import DashboardBuildNotice from '../src/dataStudio/DashboardBuildNotice';
import { emptyConfig } from '../src/dataStudio/visualization/chartTypes';

// Isolated synthetic data; no requests reach the user's application or database.
const dashboardId='00000000-0000-4000-8000-000000000001';
const legacyId='00000000-0000-4000-8000-000000000099';
const chartId='00000000-0000-4000-8000-000000000002';
const datasetId='00000000-0000-4000-8000-000000000003';
const pageId='00000000-0000-4000-8000-000000000004';
const calls:{path:string;method:string;body?:unknown}[]=[];
let publishedVersion:number|null=null;
let draftVersion=1;
const recipient={id:'00000000-0000-4000-8000-000000000006',name:'Fixture group',kind:'GROUP'};
let recipientGranted=false;
const chart={chart_id:chartId,name:'Fixture chart',version:1,config:{...emptyConfig(),dataset_id:datasetId,dataset_kind:'DIRECT',dimension:'category',aggregation:'count',chart_type:'table',filters:[]}};
const dashboard={version:2,pages:[{id:pageId,name:'Halaman 1'}],frames:[],blocks:[],style:{background:'#081522',textColor:'#e9f4ff'},cards:[{id:'00000000-0000-4000-8000-000000000005',page_id:pageId,chart_id:chartId,title:'Fixture chart',background:'#102333',x:0,y:0,w:6,h:6,mappings:[],drill_path:[]}]};
globalThis.fetch=async (input,options)=>{
  const path=String(input);const method=options?.method || 'GET';
  const body=typeof options?.body==='string'?JSON.parse(options.body):undefined;
  calls.push({path,method,body});
  let data:unknown=[];
  if(path.endsWith('/designer/dashboards')) data=[{dashboard_id:legacyId,dashboard_name:'Legacy saved',version:1}];
  if(path.endsWith('/native-designer/dashboards')) data=[{dashboard_id:dashboardId,name:'Native draft',version:draftVersion}];
  if(path.endsWith('/native-designer/dashboards/folder')) data=[{dashboard_id:dashboardId,name:'Native draft',version:publishedVersion ?? draftVersion,published_version:publishedVersion}];
  if(path.endsWith(`/native-designer/dashboards/${dashboardId}/view`)) data={name:'Native draft',version:publishedVersion ?? draftVersion,document:dashboard};
  if(path.endsWith(`/native-designer/dashboards/${dashboardId}`)) data=method==='PUT'?{dashboard_id:dashboardId,version:++draftVersion}:{name:'Native draft',version:draftVersion,document:dashboard};
  if(path.endsWith(`/native-designer/dashboards/${dashboardId}/publication`)) {
    if(method==='PUT' && body?.expected_version===draftVersion && body?.expected_published_version===publishedVersion) publishedVersion=draftVersion;
    if(method==='DELETE' && body?.expected_published_version===publishedVersion) publishedVersion=null;
    data={published_version:publishedVersion};
  }
  if(path.endsWith(`/native-connections/sharing/DASHBOARD/${dashboardId}`)) {
    data={owner_name:'Fixture owner',effective_role:'OWNER',can_manage:true,
      shares:recipientGranted ? [{...recipient,access_role:'VIEWER'}] : []};
  }
  if(path.includes(`/native-connections/sharing/DASHBOARD/${dashboardId}?`)) {
    data=path.includes('principal_type=GROUP') ? [recipient] : [];
  }
  if(path.endsWith(`/native-preview/access/DASHBOARD/${dashboardId}`) && method==='POST'
     && body?.principal_id===recipient.id && body?.principal_type==='GROUP') {
    if(body.action==='SHARE' && body.access_role==='VIEWER') recipientGranted=true;
    if(body.action==='REVOKE') recipientGranted=false;
  }
  if(path.endsWith(`/native-charts/${chartId}`)) data=chart;
  if(path.includes(`/native-chart-query/datasets/${datasetId}/columns`)) data={columns:[{name:'category',type:'text'}]};
  if(path.endsWith('/native-chart-query')) data={rows:[{dimension:'Synthetic category',series:null,value:2}],columns:[],is_sample:false,truncated:false,source_kind:'DIRECT'};
  if(path.endsWith(`/designer/dashboards/${legacyId}`)) data={name:'Legacy saved',version:1,document:dashboard};
  if(path.endsWith(`/designer/dashboards/${legacyId}/charts/${chartId}`)) data=chart;
  if(path.includes(`/designer/dashboards/${legacyId}/charts/${chartId}/columns`)) data={columns:[{name:'category',type:'text'}]};
  if(path.endsWith(`/designer/dashboards/${legacyId}/charts/${chartId}/query`)) data={rows:[{dimension:'Legacy category',series:null,value:3}],columns:[],is_sample:false,truncated:false,source_kind:'DIRECT'};
  return new Response(JSON.stringify({success:true,data}),{status:200,headers:{'Content-Type':'application/json'}});
};
const root=createRoot(document.getElementById('root')!);
const output=document.getElementById('browser-result')!;
const findButton=(text:string)=>[...document.querySelectorAll('button')].find(button=>button.textContent?.includes(text));
async function waitFor<T>(fn:()=>T|undefined, label:string):Promise<T> {
  for(let i=0;i<200;i++){const value=fn();if(value)return value;await new Promise(resolve=>setTimeout(resolve,25));}
  throw new Error(`Missing ${label}`);
}
async function testDashboardBuildNotice() {
  const entry = document.querySelector<HTMLScriptElement>('script[type="module"][src]')!;
  const previous = entry.src;
  const originalFetch = globalThis.fetch;
  let asset = 'old';
  let checks = 0;
  try {
    entry.src = '/assets/index-old.js';
    globalThis.fetch = async (input, options) => {
      if (options?.cache !== 'no-store') throw Error('Expected uncached index');
      const response = new Response(`<script type="module" src="./assets/index-${asset}.js"></script>`,
        {headers:{'content-type':'text/html'}});
      Object.defineProperty(response,'url',{value:new URL('/index.html',location.origin).href});
      checks++;
      return response;
    };
    root.render(<DashboardBuildNotice active="example" dirty={false}/>);
    await waitFor(()=>checks || undefined,'current build check');
    if (document.querySelector('.dd-build-notice')) throw Error('Same build reported as stale');
    asset='new';
    window.dispatchEvent(new Event('focus'));
    await waitFor(()=>findButton('Muat ulang aplikasi'),'new build notice');
    root.render(<DashboardBuildNotice active="example" dirty/>);
    await waitFor(()=>document.querySelector('.dd-build-notice')?.textContent?.includes('Simpan perubahan') || undefined,'unsaved work warning');
    if (findButton('Muat ulang aplikasi')) throw Error('Reload offered with unsaved edits');
  } finally {
    entry.src = previous;
    globalThis.fetch = originalFetch;
  }
}
async function testDailyHeader() {
  const columns = ['category', 'TransactionDate', 'HealthcareName'].map(name => ({name,type:name==='TransactionDate'?'date':'text'}));
  const target = {...dashboard.cards[0],y:4};
  const kpis = ['Total nilai transaksi · Amount','Jumlah baris transaksi','Total kuantitas transaksi'].map((title,i)=>({
    ...target, id:'kpi'+i, chart_id:'kpi'+i, title, x:i*4, y:2, w:4, h:2,
  }));
  const filter = (id: string, x: number, column: string) => ({
    ...target, id, chart_id:id, x, y:0, w:4, h:2, mappings:[{target_card_id:target.id, target_column:column}],
  });
  const initial: LoadedDashboard = {
    name:'Daily Tracking · Perbandingan legacy',
    document:{...dashboard,version:2,cards:[filter('clinic',8,'HealthcareName'),filter('month',4,'TransactionDate'),target,...kpis],
      blocks:[{id:'title',page_id:pageId,x:0,y:0,w:4,h:2,kind:'text',text:'●  DAILY TRACKING',image:'',alt:'',align:'left',font_size:20,color:'#ffffff'}]},
    charts:{},
  };
  for(const card of initial.document.cards){
    const config:ChartConfig={...emptyConfig(),dataset_id:datasetId,dimension:'category',chart_type:'table'};
    if(card.id==='month') {
      config.chart_type='filter_date'; config.dimension='TransactionDate';
      config.properties!.dateMode='month';
    }
    if(card.id==='clinic'){config.chart_type='filter_dropdown';config.dimension='HealthcareName';}
    if(card.id.startsWith('kpi')){config.chart_type='kpi';config.dimension='';}
    initial.charts[card.chart_id]={chart:{...chart,chart_id:card.chart_id,config},columns};
  }
  const before=JSON.stringify(initial.document);
  root.render(<ThemeProvider><DashboardDesigner initial={initial} nativeDraft /></ThemeProvider>);
  const month=await waitFor(()=>document.querySelector<HTMLInputElement>('.daily-page-header input[type="month"]') ?? undefined,'monthly selector');
  if(document.querySelectorAll('.dd-card').length!==1 || document.querySelectorAll('.dd-grid > .dd-content-block').length!==2)throw Error('Duplicate Daily Tracking header');
  const checkKpis = (loaded: boolean) => {
    const cards = [...document.querySelectorAll('.daily-tracking-root .daily-themed-card')];
    if(cards.length!==5 || !document.querySelector('.daily-comingsoon-global-ribbon'))throw Error('Missing legacy KPI preview');
    if(!['ADM','CONSULT','SURGERY','INJECT','LASER'].every((name,i)=>cards[i].textContent?.includes('# OF '+name)))throw Error('Wrong KPI order');
    if(cards[0].textContent?.includes('29,267')!==loaded || cards[4].textContent?.includes('453')!==loaded)throw Error('Clinic state mismatch');
  };
  checkKpis(false);
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value')!.set!.call(month,'2024-02');
  month.dispatchEvent(new Event('input',{bubbles:true}));
  document.querySelector<HTMLElement>('.ds-clinic-daily-control')!.click();
  (await waitFor(()=>document.querySelector<HTMLElement>('.ds-clinic-daily-option') ?? undefined,'clinic option')).click();
  await waitFor(()=>calls.find(call=>{
    const query=call.body as ChartConfig | undefined;
    return query?.chart_type==='table' && query.filters.some(f=>f.column==='HealthcareName' && f.operator==='eq' && f.value==='Synthetic category')
      && query.filters.some(f=>f.column==='TransactionDate' && f.operator==='gte' && f.value==='2024-02-01')
      && query.filters.some(f=>f.column==='TransactionDate' && f.operator==='lt' && f.value==='2024-03-01');
  }),'combined clinic and month query');
  checkKpis(true);
  // This legacy page has a single KPI template and no presentation configuration.
  if (findButton('Lihat KPI transaksi') || document.querySelector('.ddp-bar')) throw Error('Unexpected controls on legacy dashboard');
  window.dispatchEvent(new CustomEvent('coa-voice-command',{detail:'Tampilkan grafik 1'}));
  if (document.querySelector('.ddp-stage')) throw Error('Presentation must be opt-in');
  const previewWidth = document.querySelector<HTMLElement>('.dd-scene')!.clientWidth;
  document.querySelector<HTMLElement>('.dd-daily-actions summary')!.click();
  (await waitFor(()=>findButton('Edit dashboard'),'return to editor')).click();
  const focus = await waitFor(()=>findButton('Fokus kanvas'),'canvas focus');
  const scene = document.querySelector<HTMLElement>('.dd-scene')!;
  const viewport = document.querySelector<HTMLElement>('.dd-viewport')!;
  await waitFor(()=>scene.clientWidth === previewWidth && Math.abs(scene.getBoundingClientRect().width - viewport.clientWidth) < 1 ? true : undefined,'proportional canvas');
  if (!scene.querySelector('.daily-page-header') || scene.querySelectorAll('.dd-card').length !== 1) throw Error('Editor header does not match preview');
  checkKpis(true);
  if (document.querySelector('select[aria-label="Tampilan template"]')) throw Error('Unexpected legacy KPI switch');
  focus.click();
  (await waitFor(()=>findButton('Tampilkan panel'),'restore panels')).click();
  const widgets = scene.querySelectorAll<HTMLElement>('.dd-grid > .dd-content-html.dd-move-handle');
  if(widgets.length!==2)throw Error('Daily Tracking must use two draggable HTML templates');
  widgets[0].dispatchEvent(new MouseEvent('dblclick',{bubbles:true}));
  (await waitFor(()=>document.querySelector<HTMLButtonElement>('.dd-inspector .dd-edit-html') ?? undefined,'template settings')).click();
  const editor = await waitFor(()=>document.querySelector<HTMLTextAreaElement>('[aria-label="Kode HTML"]') ?? undefined,'HTML editor');
  const original = editor.value;
  if(!original.includes('data-slot="periode"') || !original.includes('data-slot="healthcare"'))throw Error('Missing interactive slots');
  const inputHtml=(html:string)=>{
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value')!.set!.call(editor,html);
    editor.dispatchEvent(new Event('input',{bubbles:true}));
  };
  inputHtml('<div onclick="alert(1)">Blocked</div>');
  await waitFor(()=>document.querySelector('dialog .dd-error') ?? undefined,'unsafe template blocked');
  inputHtml('<div data-slot="dup"></div><div data-slot="dup"></div>');
  await waitFor(()=>document.querySelector('dialog .dd-error')?.textContent?.includes('unik') ? true:undefined,'duplicate slots blocked');
  inputHtml(original.replace('DAILY TRACKING','MY DASHBOARD'));
  await waitFor(()=>document.querySelector('.dd-html-preview')?.textContent?.includes('MY DASHBOARD') ? true:undefined,'HTML preview');
  document.querySelector<HTMLButtonElement>('.dd-apply-html')!.click();
  await waitFor(()=>scene.querySelector('.daily-page-title')?.textContent==='MY DASHBOARD' ? true:undefined,'edited header');
  if(scene.querySelector<HTMLInputElement>('.daily-period-control input')?.value!=='2024-02')throw Error('Filter lost on edit');
  (await waitFor(()=>document.querySelector<HTMLButtonElement>('[aria-label="Tambahkan HTML Template"]') ?? undefined,'add template')).click();
  await waitFor(()=>scene.querySelectorAll('.dd-content-html').length===3 && scene.querySelector('[data-template-slot="tahun"]') ? true:undefined,'reusable template slots');
  scene.querySelector<HTMLElement>('.dd-content-html:has([data-template-slot="tahun"])')!.dispatchEvent(new MouseEvent('dblclick',{bubbles:true}));
  const change = await waitFor(()=>document.querySelector<HTMLSelectElement>('select[aria-label="Ganti komponen"]') ?? undefined,'component settings');
  change.value = 'text';
  change.dispatchEvent(new Event('change',{bubbles:true}));
  await waitFor(()=>scene.querySelectorAll('.dd-content-html').length===2 && scene.querySelector('.dd-content-text') ? true:undefined,'replacement in same slot');
  if(JSON.stringify(initial.document)!==before)throw Error('Preview mutated the dashboard definition');
}
async function run(){
  if(import.meta.env.VITE_STUDIO_NATIVE_DASHBOARD_DRAFTS!=='YES_LOCAL_ONLY') throw new Error('Native trial flag missing');
  let editRequest:{id:string;native?:boolean}|undefined;
  root.render(<ThemeProvider><LobbyDashboardCatalog legacy={[{id:'application',label:'Legacy application'}]} onOpenLegacy={()=>{}} canStudio onEdit={(id,native)=>{editRequest={id,native};}}/></ThemeProvider>);
  const row=await waitFor(()=>findButton('Native draft'),'native lobby row');
  if(!findButton('Legacy saved') || !findButton('Legacy application'))throw new Error('Legacy dashboards missing');
  row.dispatchEvent(new MouseEvent('dblclick',{bubbles:true}));
  await waitFor(()=>document.body.textContent?.includes('Synthetic category')?true:undefined,'native chart result');
  (await waitFor(()=>findButton('Edit di Data Studio'),'viewer edit button')).click();
  await waitFor(()=>editRequest,'edit request');
  if(editRequest?.id!==dashboardId || editRequest.native!==true)throw new Error('Native provider lost when editing');
  root.render(<ThemeProvider><DashboardCatalog initialDashboardId={dashboardId} initialDashboardNative/></ThemeProvider>);
  const save=await waitFor(()=>findButton('Simpan dashboard'),'native editor save');
  await waitFor(()=>calls.filter(call=>call.path.endsWith('/native-chart-query')).length>=2?true:undefined,'native editor chart query');
  save.click();
  const update=await waitFor(()=>calls.find(call=>call.method==='PUT' && call.path.endsWith(`/native-designer/dashboards/${dashboardId}`)),'native update');
  if((update.body as {expected_version?:number})?.expected_version!==1)throw new Error('Dashboard version missing');
  (await waitFor(()=>findButton('Native draft'),'draft catalog row')).click();
  (await waitFor(()=>{const button=findButton('Terbitkan dashboard');return button && !button.disabled ? button : undefined;},'publish button')).click();
  await waitFor(()=>publishedVersion===2?true:undefined,'published dashboard version');
  await waitFor(()=>findButton('Tarik publikasi'),'publication status');
  const access = await waitFor(() => document.querySelector<HTMLButtonElement>(
    '.dashboard-row-shell:has(.datasets-catalog-row.is-selected) button.ownership-trigger',
  ) ?? undefined,'dashboard row access');
  access.click();
  const section = await waitFor(() => {
    const popup = document.querySelector('[role="dialog"][aria-label="Ownership and sharing"]');
    return popup?.querySelector('select') ? popup : undefined;
  },'access popup');
  const kind=section.querySelector<HTMLSelectElement>('select[aria-label="Recipient type"]')!;
  kind.value='GROUP';
  kind.dispatchEvent(new Event('change',{bubbles:true}));
  const search=section.querySelector('input')!;
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value')!.set!.call(search,'Fixture');
  search.dispatchEvent(new Event('input',{bubbles:true}));
  (await waitFor(()=>section.querySelector<HTMLButtonElement>('button[aria-label="Share with Fixture group"]') ?? undefined,'share button')).click();
  await waitFor(()=>recipientGranted ? true : undefined,'group access');
  const revoke = await waitFor(()=>section.querySelector<HTMLButtonElement>('button[aria-label="Revoke access: Fixture group"]:not(:disabled)') ?? undefined,'revoke button');
  revoke.click();
  const prompt = await waitFor(()=>document.querySelector<HTMLDialogElement>('dialog.ca-core-dialog[open]') ?? undefined,'revoke confirmation');
  if(!prompt.textContent?.includes('Cabut akses Fixture group?') || !recipientGranted) throw Error('Missing group confirmation');
  prompt.querySelector<HTMLButtonElement>('.ca-dialog-primary')!.click();
  await waitFor(()=>!recipientGranted ? true : undefined,'revoked group access');
  if(calls.some(call=>call.method!=='GET' && /\/designer\/dashboards\//.test(call.path) && !call.path.includes('/native-designer/')))throw new Error('Legacy dashboard was mutated');
  root.render(<ThemeProvider><LobbyDashboardCatalog legacy={[{id:'application',label:'Legacy application'}]} onOpenLegacy={()=>{}} canStudio onEdit={()=>{}}/></ThemeProvider>);
  await waitFor(()=>findButton('Terbit · versi 2'),'published folder row');
  const legacy=await waitFor(()=>findButton('Legacy saved'),'legacy lobby row');
  legacy.dispatchEvent(new MouseEvent('dblclick',{bubbles:true}));
  await waitFor(()=>document.body.textContent?.includes('Legacy category')?true:undefined,'legacy chart result');
  if(!calls.some(call=>call.path.endsWith(`/designer/dashboards/${legacyId}/charts/${chartId}/query`)))throw new Error('Legacy viewer route missing');
  await testDailyHeader();
  await testDashboardBuildNotice();
  output.textContent='PASS native dashboard browser flow';
}
run().catch(error=>{output.textContent=`FAIL ${error instanceof Error?error.message:'browser error'}`;});
