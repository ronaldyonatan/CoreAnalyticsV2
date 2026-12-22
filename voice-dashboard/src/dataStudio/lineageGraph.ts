import type { CatalogDataset } from './datasetCatalog';
import type { SavedChart, ChartConfig } from './visualization/chartTypes';
import type { DashboardDocument } from './dashboardPersistence';
import type { PipelineDocument } from './pipelineMetadata';

export const labels = {
  connection:'Koneksi', dataset:'Dataset', pipeline:'Pipeline', metric:'Metrik', chart:'Grafik',
  dashboard:'Dashboard', deck:'Presentasi', meeting:'Rapat', kpi:'KPI', activity:'Kegiatan RKAT',
  briefing:'Executive Briefing', analysis:'Analisis', schedule:'Jadwal', policy:'Aturan',
};
export type Kind = keyof typeof labels;
export type Node = {key:string; kind:Kind; name:string; description:string; identity:string};
export type Edge = {from:string;to:string;reason:string;fields?:string[];possible?:boolean};
export type Graph = {nodes:Map<string,Node>;edges:Edge[]};
export type Root = {kind:'dataset'|'pipeline'|'connection'|'chart';id:string;name:string};
type Named = {id:string;name:string};
type Kpi = Named & {year:number;activities:(Named & {year:number})[]};
export type Details = {
  fields:string[];analyses:(Named & {fields:string[]})[];links:(Kpi & {field:string})[];
  choices:Kpi[];manage:boolean;kpiAccess:boolean;
};
export type References = {decks:(Named & {version:number;latest:boolean;meetings:Named[];
  charts:{chart:string;slide:number}[];filters:{dataset_id?:string;dateField?:string;branchField?:string}})[];
  designer:boolean;meetings:boolean;partial:boolean;briefing:boolean};
export type Documents = {
  datasets:CatalogDataset[];
  pipelines:{pipeline_id:string;pipeline_name:string;version:number;document:PipelineDocument}[];
  charts:SavedChart[];
  dashboards:{id:string;name:string;version:number;published:boolean;document:DashboardDocument}[];
  schedules:{schedule_id:string;schedule_name:string;target_id:string;target_type:string;enabled:boolean}[];
  decks:References['decks'];
  extras:Map<string,Details>;
  policies:{id:string;name:string;source:string;fields:string[];description:string}[];
  briefing:{dataset:string;name:string;config:ChartConfig}[];
};
export const keyOf=(kind:Kind,id:string)=>kind+':'+id.toLowerCase();
const distinct=(values:(string|undefined)[])=>Array.from(new Set(values.filter((v):v is string=>!!v)));
const norm=(s:string)=>s.trim().toLowerCase();
const tokens=(sql:string)=>sql.replace(/'(?:''|[^'])*'|--[^\n]*|\/\*[\s\S]*?\*\//g,' ')
  .match(/\[[^\]]+\]|"[^"]+"|`[^`]+`|[\p{L}_][\p{L}\d_$]*/gu)?.map(s=>s.replace(/^[\["`]|[\]"`]$/g,''))??[];

// Follow only active calculated columns. A filter value or a similarly named label is not a field.
export function chartReferences(config:ChartConfig, schema:string[]){
  const calculated=new Map((config.custom_columns??[]).map(c=>[norm(c.name),c.sql]));
  const known=new Map(schema.map(name=>[norm(name),name]));
  const expand=(field:string,seen=new Set<string>()):string[]=>{
    const key=norm(field);
    if(!key||seen.has(key))return [];
    const expr=calculated.get(key);
    if(!expr)return [known.get(key)??field];
    seen.add(key);
    return tokens(expr).filter(t=>!known.size||known.has(norm(t))||calculated.has(norm(t))).flatMap(t=>expand(t,seen));
  };
  const panel=config.panel;
  const dims=[config.dimension,config.series,...(config.filters??[]).map(f=>f.column)];
  const metrics:{name:string;fields:string[]}[]=[];
  if(config.measure)metrics.push({name:(config.aggregation||"nilai").toUpperCase()+'('+config.measure+')',fields:expand(config.measure)});
  if(panel?.type==='profile_mix')dims.push(panel.key,panel.scope,...panel.groups.map(g=>g.field));
  if(panel?.type==='calendar_combo'){
    for(const m of [...panel.bars,panel.line])metrics.push({name:m.label||m.field,fields:distinct([m.field,'match' in m ? String(m.match||''):'']).flatMap(t=>expand(t))});
  }
  if(panel && 'metrics' in panel)for(const m of panel.metrics){
    metrics.push({name:m.label,fields:distinct([m.field,m.scope,m.match]).flatMap(t=>expand(t))});
  }
  return {dims:distinct(dims).flatMap(t=>expand(t)),metrics};
}

function pipelineFields(p:PipelineDocument,input:string){
  const queue=[input], seen=new Set(queue), fields:string[]=[];
  while(queue.length){
    const id=queue.shift();
    for(const edge of p.edges??[]){
      if(edge.source!==id||seen.has(edge.target))continue;
      seen.add(edge.target);queue.push(edge.target);
      const data=p.nodes.find(n=>n.id===edge.target)?.data;
      if(!data)continue;
      fields.push(...(data.columns??[]),...Object.keys(data.renames??{}),...(data.rules??[]).map(r=>r.column),
        ...(data.textColumns??[]),...(data.textRules??[]).map(r=>r.column),...tokens(data.filterExpression??''),
        ...(data.formulas??[]).flatMap(f=>tokens(f.expression)),...(data.utilityConfig?.rows??[]).map(r=>r.column));
      for(const c of data.calculations??[]){
        if(c.leftKind==='column')fields.push(c.left);
        if(c.rightKind==='column')fields.push(c.right);
      }
      if(data.filterColumn)fields.push(data.filterColumn);
    }
  }
  return distinct(fields);
}

export function buildGraph(d:Documents):Graph{
  const nodes=new Map<string,Node>(), edges:Edge[]=[];
  function add(kind:Kind,id:string,name:string,description:string,identity=id){
    const key=keyOf(kind,id);
    if(!nodes.has(key))nodes.set(key,{key,kind,name,description,identity});
    return key;
  }
  const link=(from:string,to:string,reason:string,fields?:string[],possible=false)=>{
    if(from!==to)edges.push({from,to,reason,fields:fields&&distinct(fields),possible});
  };
  const source=(id:string)=>keyOf('dataset',id);
  for(const item of d.datasets){
    const key=add('dataset',item.dataset_id,item.dataset_name,[item.access_mode,item.storage_status,item.version?'v'+item.version:''].filter(Boolean).join(' · '));
    if(item.pipeline_id){
      link(keyOf('pipeline',item.pipeline_id),key,'Output Parquet terdaftar · v'+item.version,undefined,true);
    } else if(item.connection_id){
      link(add('connection',item.connection_id,item.connection_name,item.connector_type||item.connection_type||'Sumber data'),key,
        item.source_schema?.toLowerCase()==='__coreanalytics_query__'||item.source_name==='SQL Query'?'SQL Query':[item.source_schema,item.source_name].filter(Boolean).join('.')||'Koneksi dataset');
    }
    const meta=d.extras.get(item.dataset_id);
    for(const a of meta?.analyses??[]){
      link(key,add('analysis',a.id,a.name,'Analyze · tersimpan'),'Pengaturan analisis',a.fields);
    }
    for(const k of meta?.links??[]){
      const target=add('kpi',k.id,k.name,'Corporate KPI · '+k.year);
      link(key,target,'Referensi KPI yang ditautkan pengguna',k.field?[k.field]:undefined,!k.field);
      for(const a of k.activities)link(target,add('activity',a.id,a.name,'Annual RKAT · '+a.year),'Kegiatan menggunakan KPI ini');
    }
  }
  for(const p of d.pipelines){
    const key=add('pipeline',p.pipeline_id,p.pipeline_name,'Definisi tersimpan · v'+p.version);
    for(const n of p.document.nodes)if(n.data.label==='Input Dataset' && n.data.datasetId){
      const schema=d.extras.get(n.data.datasetId)?.fields;
      const mentioned=pipelineFields(p.document,n.id);
      // Multi-input joins can contain identically named columns from different sources.
      const inputs=p.document.nodes.filter(s=>s.data.label.startsWith('Input '));
      const used=inputs.length===1?mentioned.filter(f=>schema?.some(s=>norm(f)===norm(s))):[];
      link(source(n.data.datasetId),key,'Input Dataset → transformasi',used,true);
    }
  }
  for(const c of d.charts){
    const cfg=c.config, src=source(cfg.dataset_id);
    const key=add('chart',c.chart_id,c.name,cfg.chart_type+' · v'+c.version);
    const {metrics,dims}=chartReferences(cfg,d.extras.get(cfg.dataset_id)?.fields??[]);
    if(dims.length||!metrics.length)link(src,key,'Dimensi, seri atau filter',dims);
    for(const [index,m] of metrics.entries()){
      const metric=add('metric',c.chart_id+'/'+index,m.name,'Metrik dalam grafik '+c.name);
      link(src,metric,'Pengukuran · '+m.name,m.fields);
      link(metric,key,'Nilai grafik');
    }
  }
  for(const db of d.dashboards){
    const target=add('dashboard',db.id,db.name,'Dashboard Designer');
    const version=(db.published?'Terbit':'Draft')+' v'+db.version;
    const doc=db.document;
    for(const card of doc.cards){
      const page=doc.pages?.find(p=>p.id===card.page_id);
      const why=[version,page?.name,card.title].filter(Boolean).join(' · ');
      link(keyOf('chart',card.chart_id),target,why);
      const chart=d.charts.find(c=>c.chart_id===card.chart_id);
      const fields=distinct([...(card.drill_path??[]),...doc.cards.flatMap(c=>(c.mappings??[]).filter(m=>m.target_card_id===card.id).map(m=>m.target_column))]);
      if(chart&&fields.length)link(source(chart.config.dataset_id),target,why+' · interaksi',fields);
    }
    for(const f of doc.global_filters??[])link(source(f.dataset_id),target,version+' · nilai awal',[f.column]);
  }
  for(const deck of d.decks){
    // A meeting may keep an older revision. Never connect it to newer slides.
    const key=add('deck',deck.id+'/'+deck.version,deck.name,'v'+deck.version+(deck.latest?' · terbaru':' · versi rapat'),deck.id);
    for(const ref of deck.charts)link(keyOf('chart',ref.chart),key,'Slide '+ref.slide+' · v'+deck.version);
    const f=deck.filters;
    if(f?.dataset_id)link(source(f.dataset_id),key,'Filter presentasi',[f.dateField||'',f.branchField||'']);
    for(const m of deck.meetings)link(key,add('meeting',m.id,m.name,'Project Management'),'Materi rapat · v'+deck.version);
  }
  for(const b of d.briefing){
    const {dims,metrics}=chartReferences(b.config,d.extras.get(b.dataset)?.fields??[]);
    link(source(b.dataset),add('briefing','executive','Executive Briefing','Tanya CORA · LASIK'),b.name,[...dims,...metrics.flatMap(m=>m.fields)]);
  }
  for(const s of d.schedules){
    link(keyOf(s.target_type==='PIPELINE'?'pipeline':'dataset',s.target_id),add('schedule',s.schedule_id,s.schedule_name,s.enabled?'Aktif':'Nonaktif'),'Target jadwal',undefined,true);
  }
  for(const p of d.policies)link(source(p.source),add('policy',p.id,p.name,p.description),p.name,p.fields);
  return {nodes,edges:edges.filter(e=>nodes.has(e.from)&&nodes.has(e.to))};
}

export type Hit={node:Node;depth:number;possible:boolean;path:string[];via:Edge[]};
export function traverse(g:Graph,start:string,field='',reverse=false){
  const links=new Map<string,Edge[]>(), hits=new Map<string,Hit>();
  for(const e of g.edges){
    const k=reverse?e.to:e.from;
    if(!links.has(k))links.set(k,[]);
    links.get(k)!.push(e);
  }
  const queue=[start];
  for(let i=0;i<queue.length;i++){
    const current=queue[i], parent=hits.get(current);
    for(const edge of links.get(current)??[]){
      const target=reverse?edge.from:edge.to;
      if(target===start||parent?.path.includes(target))continue;
      const match=!!field && edge.fields?.some(f=>norm(f)===norm(field));
      if(current===start&&field&&!match&&!edge.possible)continue;
      const possible=!!field&&(!!parent?.possible||!!edge.possible&&!(current===start&&match));
      const existing=hits.get(target);
      if(existing&&!existing.via.includes(edge))existing.via.push(edge);
      if(existing&&(!existing.possible||possible))continue;
      const path=[...(parent?.path??[start]),target];
      hits.set(target,{node:g.nodes.get(target)!,depth:path.length-1,possible,path,via:existing?.via??[edge]});
      queue.push(target);
    }
  }
  // The shortest route to a chart is often its date axis. Prefer an applicable
  // measure for the displayed route while keeping every input in the inspector.
  if(!reverse)for(const hit of hits.values()){
    hit.path=hit.path.flatMap((key,i)=>{
      const chart=hits.get(key);
      if(chart?.node.kind!=='chart'||g.nodes.get(hit.path[i-1])?.kind!=='dataset')return [key];
      const metric=chart.via.find(edge=>{
        const m=hits.get(edge.from);
        return m?.node.kind==='metric'&&m.via.some(input=>input.from===hit.path[i-1]&&
          (!field||input.fields?.some(f=>norm(f)===norm(field))));
      });
      return metric?[metric.from,key]:[key];
    });
    hit.depth=hit.path.length-1;
  }
  return [...hits.values()].sort((a,b)=>Number(a.possible)-Number(b.possible)||a.depth-b.depth||a.node.name.localeCompare(b.node.name));
}
