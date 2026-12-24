import type { DailyMetric } from '../components/DailyMetricsGrid';
import type { CompanyCard } from './companyPanels';
import { chartColumns } from './visualization/chartTypes';
import { nativeProviderTrial } from './datasetCatalog';
import type { ChartConfig, SavedChart } from './visualization/chartTypes';
export type PersistedPage = { id: string; name: string };
export type PersistedFrame = { id: string; page_id: string; x: number; y: number; w: number; h: number };
export type FilterControl = 'month' | 'year' | 'healthcare';
export type ComponentSurface = {transparent:boolean; sky:boolean};
export type PersistedCard = PersistedFrame & {surface?:ComponentSurface; executive?:boolean; composition?:import('./executiveModel').Layout; exploration?:import('./DrillExplorer').Exploration; control?:FilterControl; background_mode?:'theme'|'custom'; chart_id: string; title: string; background: string; mappings: {target_card_id:string;target_column:string}[]; drill_path:string[] };
export type PersistedBlock = PersistedFrame & {surface?:ComponentSurface;slots?:Record<string,string>;kind:'html'|'text'|'image'|'divider'|'spacer'|'daily-header'|'daily-kpis';sources?:string[];metrics?:DailyMetric[];text:string;image:string;alt:string;color:string;font_size:number;align:'left'|'center'|'right'};
export type GlobalFilter = {id:string; dataset_id:string; column:string; mode:'value'|'month'|'current_month'|'year'|'current_year'; value:string};
export type PresentationChart = {card_id:string;alias:string;enabled:boolean};
export type PresentationPage = {
  page_id:string; voice:boolean; layout:boolean; fade:boolean; charts:PresentationChart[];
  compare_id:string|null; direction:'columns'|'rows'; sync_period:boolean;
};
export type DashboardBackdrop = {pattern:'plain'|'cosmic'|'aurora'|'contour'|'grid'; animated:boolean};
export type DashboardDocument = {version:2;cross_filter?:'dataset'|'manual';company_panels?:CompanyCard[];presentation?:PresentationPage[];global_filters?:GlobalFilter[];pages:PersistedPage[];cards:PersistedCard[];frames:PersistedFrame[];blocks:PersistedBlock[];style:{background:string;textColor:string;appearance?:'cosmic';backdrop?:DashboardBackdrop}};
export type LoadedDashboard = {name:string;document:DashboardDocument;charts:Record<string,{chart:SavedChart;columns:{name:string;type:string}[]}>};
/** JSON object ordering is not stable across BEAM/Flask round trips. */
export function dashboardFingerprint(name:string, document:DashboardDocument):string {
  const canonical = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(canonical);
    if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).sort(([a],[b]) => a.localeCompare(b)).map(([key,item]) => [key,canonical(item)]));
    return value;
  };
  return JSON.stringify(canonical({name,document}));
}
const BASE='/voice-api/api/studio';
const csrf=()=>decodeURIComponent(document.cookie.split('; ').find(item=>item.startsWith('core_csrf='))?.substring(10)||'');
export class DashboardApiError extends Error {
  readonly status:number;
  constructor(message:string, status:number) {super(message); this.status=status;}
}
export function dashboardDesignerPath(native:boolean, id?:string):string {
  const base=native ? '/native-designer/dashboards' : '/designer/dashboards';
  return id ? `${base}/${encodeURIComponent(id)}` : base;
}
export async function dashboardApi<T>(path:string,method='GET',body?:unknown):Promise<T>{
  const response=await fetch(`${BASE}${path}`,{method,credentials:'include',cache:'no-store',headers:method==='GET'?{}:{'Content-Type':'application/json','X-CSRF-Token':csrf()},body:body===undefined?undefined:JSON.stringify(body)});
  const result=await response.json().catch(()=>({}));
  if(!response.ok||result.success===false) throw new DashboardApiError(result.code||`HTTP_${response.status}`,response.status);
  return result.data as T;
}
export type DashboardCatalogEntry = {dashboard_id:string;dashboard_name:string;version:number;access_level?:number;provider:'legacy'|'native';publishedVersion?:number};
export async function loadLobbyDashboards(includeNative:boolean):Promise<{entries:DashboardCatalogEntry[];notices:string[]}> {
  const load=async(native:boolean):Promise<DashboardCatalogEntry[]>=>{
    const rows=await dashboardApi<unknown>(native ? `${dashboardDesignerPath(true)}/folder` : dashboardDesignerPath(false));
    if(!Array.isArray(rows)) throw new Error('DASHBOARD_METADATA_UNAVAILABLE');
    return rows.map((row:unknown)=>{
      if(!row || typeof row!=='object') throw new Error('DASHBOARD_METADATA_UNAVAILABLE');
      const item=row as Record<string,unknown>;
      const name=native ? item.name : item.dashboard_name;
      if(typeof item.dashboard_id!=='string' || !item.dashboard_id || typeof name!=='string' || !Number.isInteger(item.version)) throw new Error('DASHBOARD_METADATA_UNAVAILABLE');
      return {dashboard_id:item.dashboard_id,dashboard_name:name,version:item.version as number,
        publishedVersion: native && typeof item.published_version==='number' ? item.published_version : undefined,
        access_level:typeof item.access_level==='number' ? item.access_level : 30,provider:native?'native':'legacy'};
    });
  };
  const requests=[...(!nativeProviderTrial?[{native:false, request:load(false)}]:[]),...(includeNative?[{native:true, request:load(true)}]:[])];
  if (!requests.length) return {entries:[],notices:[]};
  const results=await Promise.allSettled(requests.map(item=>item.request));
  for(const result of results) if(result.status==='rejected' && result.reason instanceof DashboardApiError && (result.reason.status===401 || result.reason.status===403)) throw result.reason;
  if(results.every(result=>result.status==='rejected')) throw new Error('DASHBOARD_METADATA_UNAVAILABLE');
  const entries:DashboardCatalogEntry[]=[];const notices:string[]=[];
  results.forEach((result,index)=>{
    if(result.status==='fulfilled') entries.push(...result.value);
    else notices.push(requests[index].native ? 'Draft dashboard pribadi belum dapat dimuat.' : 'Dashboard tersimpan belum dapat dimuat.');
  });
  return {entries,notices};
}
export async function hydrateDashboard(name:string,document:DashboardDocument,viewerDashboardId?:string,nativeDraft=false):Promise<LoadedDashboard>{
  if(document.version!==2 || !Array.isArray(document.cards) || !Array.isArray(document.pages) || !Array.isArray(document.frames) || !Array.isArray(document.blocks)) throw new Error('DASHBOARD_FORMAT_UNSUPPORTED');
  const ids=[...new Set(document.cards.map(card=>card.chart_id))];
  const pairs=await Promise.all(ids.map(async id=>{
    const viewerBase=viewerDashboardId ? `/designer/dashboards/${encodeURIComponent(viewerDashboardId)}/charts/${encodeURIComponent(id)}` : '';
    const chart=await dashboardApi<SavedChart>(viewerBase || `${nativeDraft ? '/native-charts' : '/charts'}/${encodeURIComponent(id)}`);
    const config:ChartConfig=chart.config;
    const schema=await dashboardApi<{columns:{name:string;type:string}[]}>(viewerBase ? `${viewerBase}/columns?kind=${encodeURIComponent(config.dataset_kind)}` : `${nativeDraft ? '/native-chart-query' : '/charts'}/datasets/${encodeURIComponent(config.dataset_id)}/columns?kind=${encodeURIComponent(config.dataset_kind)}`);
    return [id,{chart,columns:chartColumns(config,schema.columns)}] as const;
  }));
  return {name,document,charts:Object.fromEntries(pairs)};
}
