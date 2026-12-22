import { managementCsrfHeaders } from '../management/managementCsrf';
import { nativeConnectionsBase, parquetDatasets, type CatalogDataset, type ParquetOutput } from './datasetCatalog';
import { buildGraph, keyOf, traverse, type Details, type Documents, type References, type Root } from './lineageGraph';
import { branchRevenueSpec } from '../executiveIntelligence/data/lasikRevenue';
import { patientSpec } from '../executiveIntelligence/data/lasikPatients';
import { briefingDataEnabled } from '../executiveIntelligence/data/briefingData';
import type { ChartConfig } from './visualization/chartTypes';

export const lineageEnabled=import.meta.env.VITE_STUDIO_LINEAGE==='YES_LOCAL_ONLY';
const base='/voice-api/api/studio/';
const lineage=nativeConnectionsBase+'/lineage';
const kind=(d:CatalogDataset)=>d.access_mode==='PARQUET'?'etl':d.access_mode==='STORED'?'stored':'direct';
const url=(d:CatalogDataset)=>lineage+'/'+kind(d)+'/'+encodeURIComponent(d.dataset_id);
export async function setKpi(item:CatalogDataset,action:'link'|'unlink',field:string,kpi:string){
  const response=await fetch(url(item),{credentials:'include',method:'POST',
    headers:{'Content-Type':'application/json',...managementCsrfHeaders()},body:JSON.stringify({action,field,kpi})});
  if(!response.ok||!(await response.json()).success)throw Error('LINEAGE_UPDATE_FAILED');
}

type Dashboard = Documents['dashboards'][number];
type Summary={dashboard_id:string;version:number;published_version?:number};
type Refresh={mode:string;keys:string[];date_column:string;days:number;protected:boolean;protected_keys:string[];protected_date:string};
export async function loadLineage(root:Root,signal:AbortSignal){
  const errors=new Set<string>();
  async function read<T>(path:string,label:string):Promise<T|undefined>{
    try{
      const r=await fetch(path,{signal,credentials:'include',cache:'no-store'});
      if(r.status===401)throw Error('AUTH_REQUIRED');
      if(!r.ok)throw Error();
      const body=await r.json();
      if(!body.success||!body.data)throw Error();
      return body.data as T;
    }catch(e){
      if(signal.aborted||e instanceof Error&&e.message==='AUTH_REQUIRED')throw e;
      errors.add(label);return undefined;
    }
  }
  async function rows<T>(path:string,label:string){
    const result=await read<T[]>(base+path,label);
    if(!Array.isArray(result)){errors.add(label);return []}
    return result;
  }
  // Limit concurrent metadata requests, also for catalogs with many revisions.
  async function each<T>(items:T[],run:(item:T)=>Promise<void>){
    let next=0;
    await Promise.all(Array.from({length:Math.min(4,items.length)},async()=>{
      while(next<items.length&&!signal.aborted)await run(items[next++]);
    }));
    signal.throwIfAborted();
  }
  const dash='native-designer/dashboards';
  const [direct,stored,outputs,pipelines,charts,drafts,folder,schedules,refs]=await Promise.all([
    rows<CatalogDataset>('native-connections/dataset-catalog','Direct'),
    rows<CatalogDataset>('native-connections/stored-datasets','Stored'),
    rows<ParquetOutput>('native-pipeline-outputs','Output ETL'),
    rows<{pipeline_id:string}>('native-pipeline-drafts','ETL'),
    rows<Documents['charts'][number]>('native-charts','Chart Library'),
    rows<Summary>(dash,'Draft dashboard'),rows<Summary>(dash+'/folder','Dashboard terbit'),
    rows<Documents['schedules'][number]>('native-scheduler','Scheduler'),
    read<References>(lineage+'/references','Presentasi, rapat dan briefing')
  ]);
  const d:Documents={datasets:[...direct,...stored,...parquetDatasets(outputs,true)],pipelines:[],charts,
    dashboards:[],schedules,decks:refs?.decks??[],extras:new Map(),policies:[],briefing:[]};
  if(refs?.partial||!refs?.designer)errors.add('Presentasi');
  if(!refs?.meetings)errors.add('Rapat');
  const tasks:(()=>Promise<void>)[]=[];
  for(const p of pipelines)tasks.push(async()=>{
    const doc=await read<Documents['pipelines'][number]>(base+'native-pipeline-drafts/'+encodeURIComponent(p.pipeline_id),'Definisi ETL');
    if(doc?.document?.nodes)d.pipelines.push(doc);else errors.add('Definisi ETL');
  });
  for(const [list,published] of [[drafts,false],[folder,true]] as const)for(const row of list){
    if(published&&!row.published_version)continue;
    tasks.push(async()=>{
      const path=base+dash+'/'+encodeURIComponent(row.dashboard_id)+(published?'/view':'');
      const doc=await read<Dashboard>(path,'Dokumen dashboard');
      if(doc?.document?.cards)d.dashboards.push({...doc,id:row.dashboard_id,published,version:published?row.published_version!:doc.version});
      else errors.add('Dokumen dashboard');
    });
  }
  await each(tasks,f=>f());
  const start=keyOf(root.kind,root.id);
  const initial=buildGraph(d);
  if(root.kind==='connection'&&!initial.nodes.has(start)){
    const connection={key:start,kind:root.kind,name:root.name,description:'Sumber data',identity:root.id};
    initial.nodes.set(start,connection);
    return {graph:initial,meta:undefined,fields:[] as string[],item:undefined,errors:[...errors],start};
  }
  if(!initial.nodes.has(start))throw Error('LINEAGE_ROOT_UNAVAILABLE');
  const relevant=new Set([start,...traverse(initial,start).map(h=>h.node.key)]);
  const sources=d.datasets.filter(item=>relevant.has(keyOf('dataset',item.dataset_id)));
  await each(sources,async item=>{
    const id=item.dataset_id;
    const info=await read<Details>(url(item),'Skema, analisis dan KPI');
    if(info){
      d.extras.set(id,info);
      if(!info.kpiAccess)errors.add('KPI');
      if(!info.fields.length&&kind(item)!=='direct')errors.add('Kolom dan analisis');
    }
    if(kind(item)==='stored'){
      const settings=await read<Refresh>(nativeConnectionsBase+'/stored-datasets/'+encodeURIComponent(id)+'/refresh-settings','Refresh dan Forensics');
      if(settings?.mode==='INCREMENTAL')d.policies.push({id:id+'-refresh',source:id,name:'Incremental refresh',
        description:settings.days+' hari',fields:[settings.date_column,...(settings.keys??[])]});
      if(settings?.protected)d.policies.push({id:id+'-forensics',source:id,name:'Data Forensics',
        description:'Identitas baris dan tanggal historis',fields:[settings.protected_date,...(settings.protected_keys??[])]});
    }
  });
  const daily=stored.filter(s=>s.origin_type==='NATIVE_STORED'&&!s.archived&&s.storage_status==='READY'&&s.dataset_name.toLowerCase().replace(/\s/g,'')==='dailytrackingquery');
  if(daily.length===1&&briefingDataEnabled()&&refs?.briefing){
    const dataset=daily[0].dataset_id;
    // Only inspect the actual field bindings. Never execute a briefing query here.
    d.briefing.push({dataset,name:'Pendapatan LASIK per cabang',config:branchRevenueSpec(dataset,'2026-09-30') as ChartConfig},
      {dataset,name:'Jumlah pasien LASIK',config:patientSpec(dataset,'2026-09-30') as ChartConfig});
  }
  const graph=buildGraph(d);
  const item=sources.find(s=>keyOf('dataset',s.dataset_id)===start);
  const meta=item?d.extras.get(item.dataset_id):undefined;
  const fields=meta?.fields.length?meta.fields:[...new Set(graph.edges.filter(e=>e.from===start).flatMap(e=>e.fields??[]))].sort();
  return {graph,meta,fields,item,errors:[...errors],start};
}
export type Lineage=Awaited<ReturnType<typeof loadLineage>>;
