import React from 'react';
import { createRoot } from 'react-dom/client';
import { ThemeProvider } from '../src/theme/ThemeContext';
import LobbyDashboardCatalog from '../src/lobby/LobbyDashboardCatalog';
import DashboardCatalog from '../src/dataStudio/DashboardCatalog';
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
  if(path.includes(`/native-designer/dashboards/${dashboardId}/publication/directory?`)) {
    data=path.includes('principal_type=GROUP') ? [recipient] : [];
  }
  if(path.endsWith(`/native-designer/dashboards/${dashboardId}/publication/shares`)) {
    if(method==='POST' && body?.principal_id===recipient.id && body?.principal_type==='GROUP') recipientGranted=true;
    if(method==='DELETE' && body?.principal_id===recipient.id) recipientGranted=false;
    data=recipientGranted ? [recipient] : [];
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
    '.dashboard-row-shell:has(.datasets-catalog-row.is-selected) button[aria-label="Kelola akses dashboard"]',
  ) ?? undefined,'dashboard row access');
  access.click();
  const section = await waitFor(() => {
    const popup = document.querySelector('[role="dialog"][aria-label="Akses dashboard"]');
    return popup?.querySelector('select') ? popup : undefined;
  },'access popup');
  const kind=section.querySelector('select')!;
  kind.value='GROUP';
  kind.dispatchEvent(new Event('change',{bubbles:true}));
  const search=section.querySelector('input')!;
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value')!.set!.call(search,'Fixture');
  search.dispatchEvent(new Event('input',{bubbles:true}));
  (await waitFor(()=>{const button=findButton('Cari penerima');return button && !button.disabled ? button : undefined;},'recipient search')).click();
  (await waitFor(()=>findButton('Berikan akses lihat'),'share button')).click();
  await waitFor(()=>recipientGranted ? true : undefined,'group access');
  (await waitFor(()=>findButton('Cabut akses'),'revoke button')).click();
  await waitFor(()=>!recipientGranted ? true : undefined,'revoked group access');
  if(calls.some(call=>call.method!=='GET' && /\/designer\/dashboards\//.test(call.path) && !call.path.includes('/native-designer/')))throw new Error('Legacy dashboard was mutated');
  root.render(<ThemeProvider><LobbyDashboardCatalog legacy={[{id:'application',label:'Legacy application'}]} onOpenLegacy={()=>{}} canStudio onEdit={()=>{}}/></ThemeProvider>);
  await waitFor(()=>findButton('Terbit · versi 2'),'published folder row');
  const legacy=await waitFor(()=>findButton('Legacy saved'),'legacy lobby row');
  legacy.dispatchEvent(new MouseEvent('dblclick',{bubbles:true}));
  await waitFor(()=>document.body.textContent?.includes('Legacy category')?true:undefined,'legacy chart result');
  if(!calls.some(call=>call.path.endsWith(`/designer/dashboards/${legacyId}/charts/${chartId}/query`)))throw new Error('Legacy viewer route missing');
  output.textContent='PASS native dashboard browser flow';
}
run().catch(error=>{output.textContent=`FAIL ${error instanceof Error?error.message:'browser error'}`;});
