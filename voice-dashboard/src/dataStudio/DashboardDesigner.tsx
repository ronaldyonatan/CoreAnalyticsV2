import {createPortal} from 'react-dom';
import DailyFilterHealthcare from '../components/PanelFilterHealthcare';
import { BLANK_TEMPLATE, parseTemplate, renderTemplate } from './htmlTemplate';
import TemplateEditor from './TemplateEditor';
import { FilterPalette, PeriodFilter } from './TemplateFilters';
import { validControl, draggedControl, periodSelection } from './templateControls';
import { headerMarkup, metricsMarkup } from './dailyTrackingTemplates';
import type { FilterControl, PresentationPage } from './dashboardPersistence';
import { DashboardPresentation, PresentationSettings } from './DashboardPresentation';
import { aliasIssue, plotList, reconcilePage } from './presentationCommands';
import { dailyTrackingHeader, dailyTrackingKpiRow } from './dailyTrackingPreview';
import { currentMonth, monthRange } from './monthFilter';
import { useStudioTabTransition } from './useStudioTabTransition';
import { ExpandablePanel } from './visualization/ExpandablePanel';
import { chartColumns, chartQuerySpec, hasPanelHeader } from './visualization/chartTypes';
import { memo, useContext, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { DragEvent, MutableRefObject } from 'react';
import { Maximize2, Minimize2 } from 'lucide-react';
import { GridLayout, type GridLayoutProps, getCompactor } from 'react-grid-layout/react';
import { transformStrategy } from 'react-grid-layout/core';
import { WidthProvider } from 'react-grid-layout/legacy';
import { useDashboardCanvasFit } from './useDashboardCanvasFit';
import 'react-grid-layout/css/styles.css';
import 'react-resizable/css/styles.css';
import { dashboardQuery, mappedMonth } from './dashboardInteractions';
import { removePageCardReferences } from './dashboardPages';
import { FRAME_PRESETS, canApplyGridLayout, findFreePlacement, fitPresetWidths, gridCollisions, gridDropIntent, insertFrameRow, isFreeGap, makeFrames, moveGridItem, repairGridCollisions, reflowGridRows, reflowResizedGrid } from './dashboardLayout';
import type { Frame } from './dashboardLayout';
import type { DropIntent } from './dashboardLayout';
import type { DrillStep, Interaction, Selection } from './dashboardInteractions';
import type { ChartResult, SavedChart } from './visualization/chartTypes';
import { SharedChart } from './visualization/SharedChart';
import { UniverseCatalogHeader } from '../design-system/components/universe';
import { useTheme } from '../theme/ThemeContext';
import VoiceCommandToggle from '../components/VoiceCommandToggle';
import { CompanyPresentation } from './CompanyPresentation';
import { ReportCard } from './CompanyReport';
import { CompanySourceContext } from './companySource';
import { companyDefinition, companySource, type Report } from './companyPanels';
import { dashboardFingerprint } from './dashboardPersistence';
import NativeObjectSharing from './NativeObjectSharing';
import OwnershipGrid from './OwnershipGrid';
import { loadDatasetCatalog } from './datasetCatalog';
import type { CatalogDataset } from './datasetCatalog';
import type { DailyMetric } from '../components/DailyMetricsGrid';
import type { DashboardDocument, LoadedDashboard, PersistedBlock, GlobalFilter } from './dashboardPersistence';
import './dashboard-designer.css';
import './dashboard-cosmic.css';
import './daily-tracking-preview.css';
import './html-template.css';

const Grid = WidthProvider<GridLayoutProps>(GridLayout);
type Column = { name: string; type: string };
export type OrganizationSource = {
  charts:LoadedDashboard['charts'];
  datasets:CatalogDataset[];
  query:(id:string,spec:unknown,signal:AbortSignal)=>Promise<ChartResult>;
};
type Card = { organizationQuery?:OrganizationSource['query']; report?:Report; control?:FilterControl; backgroundMode?:'theme'|'custom'; pageId: string; id: string; chart: SavedChart; columns: Column[]; title: string; background: string; x: number; y: number; w: number; h: number; mappings: {targetCardId: string; targetColumn: string}[]; drillPath: string[] };
const storedLayout=(card:Card)=>({id:card.id,...(card.control ? {control:card.control} : {}),...(card.backgroundMode ? {background_mode:card.backgroundMode} : {}),page_id:card.pageId,title:card.title,background:card.background,x:card.x,y:card.y,w:card.w,h:card.h,mappings:card.mappings.map(mapping => ({target_card_id:mapping.targetCardId,target_column:mapping.targetColumn})),drill_path:card.drillPath});
type LayoutItem = { i: string; x: number; y: number; w: number; h: number };
type ContentKind = PersistedBlock['kind'];
type PaletteKind = Exclude<ContentKind, 'daily-header'|'daily-kpis'>;
const METRICS: DailyMetric[] = ['ADM', 'CONSULT', 'SURGERY', 'INJECT', 'LASER'];
type PageFrame = Frame & { pageId: string };
type ContentBlock = PageFrame & Pick<PersistedBlock, 'sources' | 'metrics' | 'slots'> & { kind: ContentKind; text: string; image: string; alt: string; color: string; fontSize: number; align: 'left' | 'center' | 'right' };
const CONTENT_TYPES: { kind: PaletteKind; label: string; icon: string }[] = [
  { kind: 'html', label: 'HTML Template', icon: '‹/›' },
  { kind: 'text', label: 'Teks & judul', icon: 'T' },
  { kind: 'image', label: 'Gambar', icon: '▧' },
  { kind: 'divider', label: 'Garis pemisah', icon: '—' },
  { kind: 'spacer', label: 'Ruang kosong', icon: '↕' },
];
const csrf = () => decodeURIComponent(document.cookie.split('; ').find(s => s.startsWith('core_csrf='))?.substring(10) || '');
async function request<T>(path: string, method = 'GET', body?: unknown, signal?: AbortSignal, base = '/voice-api/api/studio/charts'): Promise<T> {
  const response = await fetch(`${base}${path}`, { method, credentials: 'include', cache: 'no-store', signal,
    headers: method === 'GET' ? {} : { 'Content-Type': 'application/json', 'X-CSRF-Token': csrf() },
    body: body === undefined ? undefined : JSON.stringify(body) });
  const data = await response.json().catch(() => ({}));
  if (!response.ok || data.success === false) throw new Error(data.code || `HTTP_${response.status}`);
  return data.data as T;
}
const dateColumn = (type: string) => /^(date|datetime|datetime2|smalldatetime|datetimeoffset|timestamp)(?:\b|\()/i.test(type);
const isFilter = (card: Card) => card.chart.config.chart_type.startsWith('filter_');
const matchesDefault = (card:Card, item:GlobalFilter) => {
  if (!isFilter(card) || item.dataset_id!==card.chart.config.dataset_id || item.column!==card.chart.config.dimension) return false;
  if (card.chart.config.chart_type==='filter_dropdown') return item.mode==='value';
  if (item.mode==='value') return false;
  const year=item.mode==='year' || item.mode==='current_year';
  return card.control==='year' ? year : card.control==='month' || card.chart.config.properties?.dateMode==='month' ? !year : true;
};

type CachedChart = { key: string; revision: number; result: ChartResult };
type ChartDataProps = {
  card: Card; interactions: Interaction[]; selections: Selection[]; steps: DrillStep[];
  cache: MutableRefObject<Map<string, CachedChart>>; revision: number; viewerDashboardId?: string; nativeDraft?: boolean;
};
function queryCard(card:Card, body:unknown, signal:AbortSignal, nativeDraft?:boolean, viewerDashboardId?:string) {
  if (card.organizationQuery) return card.organizationQuery(card.chart.chart_id,body,signal);
  const viewerBase = viewerDashboardId ? `/voice-api/api/studio/designer/dashboards/${encodeURIComponent(viewerDashboardId)}/charts/${encodeURIComponent(card.chart.chart_id)}` : undefined;
  return request<ChartResult>(nativeDraft ? '' : '/query','POST',body,signal,nativeDraft ? '/voice-api/api/studio/native-chart-query' : viewerBase);
}

function GlobalFilterValues({card, column, value, onChange, nativeDraft, viewerDashboardId}: {
  card?:Card; column:string; value:string; onChange:(value:string)=>void; nativeDraft?:boolean; viewerDashboardId?:string;
}) {
  const [state,setState]=useState<{status:'idle'|'loading'|'ready'|'error'; values:string[]; truncated:boolean}>({status:'idle',values:[],truncated:false});
  useEffect(()=>{
    if (!card || !column) {setState({status:'idle',values:[],truncated:false});return;}
    const controller=new AbortController();
    setState({status:'loading',values:[],truncated:false});
    const spec={dataset_id:card.chart.config.dataset_id,dataset_kind:card.chart.config.dataset_kind,
      dimension:column,measure:'',series:'',aggregation:'count',chart_type:'filter_dropdown',
      filters:[],sort:'dimension_asc',limit:250,
      ...(card.chart.config.custom_columns?.length ? {custom_columns:card.chart.config.custom_columns} : {})};
    void queryCard(card,spec,controller.signal,nativeDraft,viewerDashboardId).then(result=>{
      if (controller.signal.aborted) return;
      if (result.is_sample) throw new Error('SAMPLE');
      const values=[...new Set(result.rows.map(row=>row.dimension).filter(item=>typeof item==='string' && item!=='' && item!=='(NULL)' && item.length<=256))];
      setState({status:'ready',values,truncated:result.truncated});
    }).catch(()=>{if(!controller.signal.aborted)setState({status:'error',values:[],truncated:false});});
    return ()=>controller.abort();
  },[card?.chart, column, nativeDraft, viewerDashboardId]);
  return <label>Nilai<select aria-label="Nilai filter global" value={value} disabled={!card || !column || state.status==='loading'} onChange={e=>onChange(e.target.value)}>
    <option value="">{state.status==='loading' ? 'Memuat nilai…' : 'Semua nilai'}</option>
    {value && !state.values.includes(value) && <option value={value}>{value} · tersimpan</option>}
    {state.values.map(item=><option key={item} value={item}>{item}</option>)}
  </select>{state.status==='error' && <small role="status">Nilai belum dapat dimuat. Pilihan tersimpan tetap digunakan.</small>}
    {state.status==='ready' && state.truncated && <small role="status">Daftar dibatasi 250 nilai pertama. Nilai tersimpan tetap digunakan.</small>}
    {state.status==='ready' && !state.values.length && <small role="status">Tidak ada nilai yang dapat dipilih.</small>}
  </label>;
}

function fullscreenPeriod({card,interactions,selections,nativeDraft,viewerDashboardId}:ChartDataProps) {
  const binding=mappedMonth(card.id,interactions,selections);
  if (!binding) return;
  return {month:binding.month,load:async (month:string,ytd:boolean,signal:AbortSignal)=>{
    const range=monthRange(month);
    if (!range) throw new Error('INVALID_DATE_RANGE');
    const preview=selections.map(s=>s.sourceCardId===binding.source ?
      {sourceCardId:binding.source,from:ytd ? month.slice(0,4)+'-01-01' : range.from,to:range.to} : s);
    const spec=dashboardQuery(card.chart.config,card.id,card.columns.map(c=>c.name),interactions,preview,[],[]);
    const result=await queryCard(card,chartQuerySpec(spec),signal,nativeDraft,viewerDashboardId);
    if (result.truncated || result.is_sample) throw new Error('INCOMPLETE_AGGREGATION');
    return result.rows;
  }};
}

function useChartData({ card, interactions, selections, steps, cache, revision, viewerDashboardId, nativeDraft }: ChartDataProps) {
  const [result, setResult] = useState<ChartResult | null>(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const incoming = interactions.filter(i => i.sourceCardId !== card.id && i.mappings.some(m => m.targetCardId === card.id));
  const signature = JSON.stringify({ interactions: incoming, selections: selections.filter(s => incoming.some(i => i.sourceCardId === s.sourceCardId)), steps, path: card.drillPath });
  useEffect(() => {
    const controller = new AbortController();
    const run = async () => {
    try {
      const validPath = card.drillPath.every(Boolean) ? card.drillPath : [];
      const spec = dashboardQuery(card.chart.config, card.id, card.columns.map(c => c.name), interactions, selections, validPath, validPath.length ? steps : []);
      const body = chartQuerySpec(spec);
      const key = JSON.stringify({ chart: card.chart.chart_id, version: card.chart.version, body });
      const cached = cache.current.get(card.id);
      if (cached && cached.key === key && cached.revision !== revision) {
        cache.current.set(card.id, { ...cached, revision });
        setResult(cached.result); setError(''); setLoading(false); return;
      }
      setResult(null); setError(''); setLoading(true);
      await queryCard(card,body,controller.signal,nativeDraft,viewerDashboardId).then(data => {
        if (data.is_sample) throw new Error('CHART_SAMPLE_AGGREGATION_REJECTED');
        if (!controller.signal.aborted) { cache.current.set(card.id, { key, revision, result: data }); setResult(data); }
      }).catch(err => { if (!controller.signal.aborted) setError(err instanceof Error && err.message === 'CHART_SOURCE_LIMIT_EXCEEDED' ? 'Collection Typesense melebihi batas pembacaan chart (10.000 dokumen atau 4 MiB).' : err instanceof Error ? err.message : 'CHART_QUERY_FAILED'); })
        .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    } catch (err) { setResult(null); setLoading(false); setError(err instanceof Error ? err.message : 'CHART_QUERY_FAILED'); }
    };
    void run();
    return () => controller.abort();
    // The serialized signature represents all interaction inputs and avoids a request on layout changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [card.id, card.chart, card.columns, signature, cache, revision, viewerDashboardId, nativeDraft]);
  const current = selections.find(s => s.sourceCardId === card.id);
  const values = [...new Set((result?.rows || []).map(row => row.dimension))];
  const selected = current && 'value' in current ? current.value : '';
  const date = current && !('value' in current) ? current : { from: '', to: '' };
  return { result, loading, error, selected, date, values };
}

// Upgrade only the original comparison template. Subsequent renders and saves
// use explicit block IDs and source IDs, regardless of titles or coordinates.
function initialBlocks(initial: LoadedDashboard | undefined, cards: Card[], frames: PageFrame[]): ContentBlock[] {
  if (!initial) return [];
  const blocks = initial.document.blocks.map<ContentBlock>(block => ({
    id:block.id, pageId:block.page_id, x:block.x, y:block.y, w:block.w, h:block.h,
    kind:block.kind, text:block.text, image:block.image, alt:block.alt, color:block.color,
    fontSize:block.font_size, align:block.align, sources:block.sources, metrics:block.metrics,
  }));
  if (initial.document.pages.length === 1 && !blocks.some(b => b.sources || b.kind === 'html')) {
    const header = dailyTrackingHeader(initial.name, cards, blocks);
    if (header && !frames.some(f => f.y < header.height)) {
      const title = blocks.find(b => header.ids.has(b.id))!;
      const row = dailyTrackingKpiRow(header.height, cards, blocks, frames);
      Object.assign(title, {kind:'daily-header', text:'DAILY TRACKING', x:0, w:12, h:header.height,
        sources:[header.month.id,header.clinic.id]});
      if (row && cards.length + frames.length + blocks.length < 40) {
        blocks.push({...title, kind:'daily-kpis', id:crypto.randomUUID(), text:'', y:header.height,
          h:row.height, sources:[...row.ids], metrics:METRICS});
      }
    }
  }
  return blocks.map(block => {
    if (block.kind === 'html') {
      const slots = initial.document.blocks.find(b => b.id === block.id)?.slots ?? {};
      return {...block, slots, sources:Object.values(slots)};
    }
    if (block.kind !== 'daily-header' && block.kind !== 'daily-kpis') return block;
    const header = block.kind === 'daily-header';
    const slots:Record<string,string> = {};
    block.sources?.forEach((id,index) => {
      const type = cards.find(c => c.id === id)?.chart.config.chart_type;
      const key = header ? type === 'filter_date' ? 'periode' : 'healthcare' : 'kpi'+(index+1);
      slots[key] = id;
    });
    const text = header ? headerMarkup(block.text,slots) : metricsMarkup(block.metrics ?? METRICS,slots);
    return {...block,kind:'html',text,slots,metrics:undefined,sources:Object.values(slots)};
  });
}

function HealthcareFilter({source, select}: {source:ChartDataProps;select:(id:string,s:Selection|null)=>void}) {
  const {values,selected,loading,error,result} = useChartData(source);
  const id=source.card.id;
  return <div className="daily-healthcare-filter-wrap" data-tour="healthcare-selector">
    <DailyFilterHealthcare healthcareList={values.filter(v => v && v!=='(NULL)').map(value=>({healthcareID:value,healthcareName:value}))}
      selectedId={selected} onSelect={value=>select(id,value?{sourceCardId:id,value}:null)}/>
    {loading && <small role="status">Memuat daftar klinik…</small>}
    {error && <small role="alert">Daftar klinik tidak dapat dimuat · {error}</small>}
    {result?.truncated && <small>Daftar klinik mengikuti batas chart.</small>}
  </div>;
}

// The grid repaints as the pointer moves. Chart contents only depend on their data and settings.
const noSteps: DrillStep[] = [];
// Each comparison side owns its result and cancellation lifecycle. Reuse the
// authorized chart query and fullscreen renderer, without editing the saved grid.
function PresentedChart({height,...props}:Omit<ChartDataProps,'cache'>&{height:number}){
  const cache=useRef(new Map<string,CachedChart>());
  const source={...props,cache};
  const {result,error}=useChartData(source);
  const {chart,title}=props.card;
  if(error)return <p className="dd-error" role="alert">Grafik gagal dimuat ({error}).</p>;
  if(!result)return <div className="dd-chart-loading" role="status"><span className="dd-loading-spinner"/>Memuat grafik…</div>;
  return <SharedChart kind={chart.config.chart_type} panel={chart.config.panel} properties={chart.config.properties}
    title={title||chart.name} rows={result.rows} truncated={result.truncated} height={height} compact={height<260}
    panelPeriod={chart.config.panel?fullscreenPeriod(source):undefined}/>;
}

const ChartCard = memo(function ChartCard({ select, drillTo, compact, ...source }: ChartDataProps & {
  select: (cardId: string, selection: Selection | null) => void;
  drillTo: (cardId: string, steps: DrillStep[]) => void;
  compact?: boolean;
}) {
  const { card, steps } = source;
  const onSelection = (selection: Selection | null) => select(card.id, selection);
  const onDrill = (path: DrillStep[]) => drillTo(card.id, path);
  const { result, loading, error, selected, date, values } = useChartData(source);
  const choose = (value: string) => onSelection(value ? {sourceCardId:card.id,value} : null);
  const drill = (value: string) => {
    if (!value || value === '(NULL)' || steps.length >= card.drillPath.length - 1) return;
    onDrill([...steps, { column: card.drillPath[steps.length], value }]);
    onSelection(null);
  };
  return <div className="dd-card-body">
    {loading && <div className="dd-chart-loading" role="status"><span className="dd-loading-spinner" aria-hidden="true"/><span>Memuat data chart…</span></div>}
    {error && <p className="dd-error" role="alert">Data tidak dapat dimuat: {error}</p>}
    {result && card.chart.config.chart_type === 'filter_dropdown' && <label className="dd-filter"><span>{card.chart.config.dimension}</span><select value={selected} onChange={e => choose(e.target.value)}><option value="">Semua</option>{values.map(v => <option key={v} value={v} disabled={v === '(NULL)'}>{v}</option>)}</select>{result.truncated && <small>Daftar nilai dibatasi oleh konfigurasi chart.</small>}</label>}
    {result && card.chart.config.chart_type === 'filter_date' && (card.chart.config.properties?.dateMode === 'month' ? <div className="dd-date dd-month"><label>Bulan<input type="month" min="0001-01" max="9999-11" value={date.from?.slice(0,7) || ''} onChange={e => { const range = monthRange(e.target.value); onSelection(range ? {sourceCardId:card.id,...range} : null); }}/></label><button type="button" onClick={() => onSelection(null)}>Reset</button></div> : <div className="dd-date"><label>Dari<input type="date" value={date.from || ''} onChange={e => onSelection({sourceCardId:card.id,from:e.target.value,to:date.to})}/></label><label>Sampai<input type="date" value={date.to || ''} onChange={e => onSelection({sourceCardId:card.id,from:date.from,to:e.target.value})}/></label><button type="button" onClick={() => onSelection(null)}>Reset</button></div>)}
    {result && !isFilter(card) && <><SharedChart panelPeriod={card.chart.config.panel ? fullscreenPeriod(source) : undefined} truncated={result.truncated} panel={card.chart.config.panel} kind={card.chart.config.chart_type} rows={result.rows} title={card.title} height={compact ? Math.max(200, card.h * 42 - 30) : Math.max(260, card.h * 64 - 110)} compact={compact} properties={card.chart.config.properties} onSelectDimension={value => { if (value !== '(NULL)') choose(value); }}/>
      {!card.chart.config.panel && (card.mappings.length > 0 || card.drillPath.length > 1) && <div className="dd-interactive"><label>Pilih kategori<select value={selected} onChange={e => choose(e.target.value)}><option value="">Semua</option>{values.map(v => <option key={v} value={v} disabled={v === '(NULL)'}>{v}</option>)}</select></label>{card.drillPath.length > 1 && <button type="button" disabled={!selected || steps.length >= card.drillPath.length - 1} onClick={() => drill(selected)}>Drill down</button>}{steps.length > 0 && <button type="button" onClick={() => {onDrill(steps.slice(0,-1)); onSelection(null);}}>← {steps.map(s => s.value).join(' / ')}</button>}</div>}
      {result.truncated && <small className="dd-note">Hasil mengikuti batas Top N chart.</small>}</>}
  </div>;
});

function TemplateSettings({block, names, busy, pageCards, gridCards, catalog, onChoose, onLibrary, onEdit, onChart, onTarget, onRelease}:{
  block:ContentBlock; names:string[]; busy:boolean; pageCards:Card[]; gridCards:Card[]; catalog:SavedChart[];
  onChoose:(name:string,value:string)=>void; onLibrary:()=>void; onEdit:()=>void; onChart:(id:string)=>void;
  onTarget:(name:string)=>void; onRelease:()=>void;
}) {
    return <div className="dd-template-options">
      <button type="button" className="dd-edit-html" disabled={!!busy} onClick={()=>onEdit()}>‹/› Edit HTML</button>
      <p className="dd-note">Buat slot dengan <code>{'<div data-slot="nama"></div>'}</code> lalu tarik filter atau chart ke sana.</p>
      {names.length > 0 && <button type="button" onClick={()=>onLibrary()}>Buka Chart Library</button>}
      {names.map(name=>{
        const card=pageCards.find(c=>c.id===block.slots?.[name]);
        return <div key={name} className="dd-template-setting">
          <label>{name}<select disabled={!!busy} aria-label={'Slot '+name} value={card ? 'grid:'+card.id : ''}
            onChange={e=>onChoose(name,e.target.value)}>
            <option value="">Slot kosong</option>
            <optgroup label="Kanvas">{[...gridCards,...(card?[card]:[])].map(c=>
              <option key={c.id} value={'grid:'+c.id}>{c.title}</option>)}</optgroup>
            <optgroup label="Chart Library">{catalog.map(c=><option key={c.chart_id} value={'lib:'+c.chart_id}>{c.name}</option>)}</optgroup>
          </select></label>
          {card ? <div className="dd-source-option">
            <button type="button" onClick={()=>onChart(card.id)}>Atur chart</button>
            <button type="button" disabled={!!busy} title="Kembalikan ke kanvas" onClick={()=>onChoose(name,'')}>Lepas</button>
          </div> : <button type="button" onClick={()=>onTarget(name)}>Pilih dari library</button>}
        </div>;
      })}
      {!!block.sources?.length && <button type="button" disabled={!!busy} onClick={()=>onRelease()}>Lepaskan semua chart</button>}
    </div>;
}

export default function DashboardDesigner({ onDirtyChange, onBack, onNameChange, onSave, initial, readOnly = false, startInEditor = false, onRequestEdit, viewerDashboardId, nativeDraft = false, dashboardId, organization }: { organization?:OrganizationSource; onDirtyChange?: (dirty: boolean) => void; onBack?: () => void; onNameChange?: (name: string) => void; onSave?: (name: string, document: DashboardDocument) => Promise<void>; initial?: LoadedDashboard; readOnly?: boolean; startInEditor?: boolean; onRequestEdit?: () => void; viewerDashboardId?: string; nativeDraft?: boolean; dashboardId?: string }) {
  const editorRef = useRef<HTMLElement>(null);
  const chartCache = useRef(new Map<string, CachedChart>());
  const resizeBeforeRef = useRef<readonly LayoutItem[]>([]);
  const dragBeforeRef = useRef<readonly LayoutItem[]>([]);
  const [moving, setMoving] = useState(false);
  const [dragPreview, setDragPreview] = useState<DropIntent | null>(null);
  const [freePreview, setFreePreview] = useState<LayoutItem | null>(null);
  const [gridRevision, setGridRevision] = useState(0);
  const [fullscreen, setFullscreen] = useState(false);
  const [pages, setPages] = useState(() => initial?.document.pages ?? [{ id: crypto.randomUUID(), name: 'Halaman 1' }]);
  const [activePage, setActivePage] = useState<string>(() => pages[0].id);
  const { contentRef: pageContentRef, transition: transitionPage } = useStudioTabTransition();
  const [catalog, setCatalog] = useState<SavedChart[]>([]);
  const company=useContext(CompanySourceContext);
  const [cards, setCards] = useState<Card[]>(() => {
    if(!initial)return [];
    return [...initial.document.cards,...(initial.document.company_panels??[])].map(card=>{
      const info='report' in card?companyDefinition(card.report):initial.charts[card.chart_id];
      return {organizationQuery:organization?.query,id:card.id,report:'report' in card?card.report:undefined,control:card.control,backgroundMode:card.background_mode,
        pageId:card.page_id,x:card.x,y:card.y,w:card.w,h:card.h,...info,title:card.title,background:card.background,
        mappings:card.mappings.map(mapping=>({targetCardId:mapping.target_card_id,targetColumn:mapping.target_column})),drillPath:card.drill_path};
    });
  });
  const [frames, setFrames] = useState<PageFrame[]>(() => (initial?.document.frames ?? []).map(frame => ({id:frame.id,pageId:frame.page_id,x:frame.x,y:frame.y,w:frame.w,h:frame.h})));
  const [blocks, setBlocks] = useState(() => initialBlocks(initial, cards, frames));
  const [editingHtml,setEditingHtml] = useState('');
  const [filterTarget,setFilterTarget] = useState('');
  const [settingsOpen,setSettingsOpen] = useState(false);
  const [confirmPageRemoval,setConfirmPageRemoval] = useState(false);
  const [dashboardSettingsTab,setDashboardSettingsTab] = useState<'information'|'general'|'filters'|'presentation'>('information');
  const [informationDatasets,setInformationDatasets] = useState<CatalogDataset[]>([]);
  const [informationStatus,setInformationStatus] = useState<'idle'|'loading'|'ready'|'error'>('idle');
  const [informationSearch,setInformationSearch] = useState('');
  useEffect(() => {
    if (!settingsOpen || dashboardSettingsTab === 'general' || dashboardSettingsTab === 'presentation') return;
    if (organization) { setInformationDatasets(organization.datasets); setInformationStatus('ready'); return; }
    const controller = new AbortController(); setInformationStatus('loading');
    loadDatasetCatalog(controller.signal, import.meta.env.VITE_STUDIO_NATIVE_CHARTS === 'YES_LOCAL_ONLY', {includeArchived:true})
      .then(result => { if (!controller.signal.aborted) {setInformationDatasets(result.items);setInformationStatus('ready');} })
      .catch(() => {if (!controller.signal.aborted) setInformationStatus('error');});
    return () => controller.abort();
  }, [settingsOpen,dashboardSettingsTab,organization]);

  const [contextMenu,setContextMenu] = useState<{id:string;x:number;y:number}|null>(null);
  useEffect(()=>{if(!contextMenu)return; const close=()=>setContextMenu(null); const key=(e:KeyboardEvent)=>{if(e.key==='Escape'){e.stopPropagation();close();}}; window.addEventListener('pointerdown',close);window.addEventListener('keydown',key);window.addEventListener('scroll',close,true);return()=>{window.removeEventListener('pointerdown',close);window.removeEventListener('keydown',key);window.removeEventListener('scroll',close,true);};},[contextMenu]);
  const htmlBlock = blocks.find(b=>b.id===editingHtml);
  const [slotTarget,setSlotTarget] = useState<{block:string; name:string}|null>(null);
  const [hoverSlot,setHoverSlot] = useState('');
  const templates = useMemo(() => new Map(blocks.filter(b=>b.kind==='html').map(b=>[b.id,parseTemplate(b.text)])),[blocks]);
  const [selectedFrame, setSelectedFrame] = useState('');
  const [palette, setPalette] = useState<'layout' | 'chart' | 'content'>(blocks.some(b => b.sources) ? 'content' : 'layout'); const [frameHeight, setFrameHeight] = useState(5);
  const [presentationDraft,setPresentationDraft] = useState<PresentationPage[]>(()=>initial?.document.presentation??[]);
  const presentation = useMemo(()=>pages.flatMap(page=>{
    const config=presentationDraft.find(item=>item.page_id===page.id);
    return config?[reconcilePage(page.id,cards.filter(c=>c.pageId===page.id),config)]:[];
  }),[presentationDraft,pages,cards]);
  const pagePresentation=presentation.find(item=>item.page_id===activePage);
  const [globalFilters,setGlobalFilters] = useState<GlobalFilter[]>(() => initial?.document.global_filters ?? []);
  const [editingDefaultId,setEditingDefaultId] = useState('');
  const [selectedId, setSelectedId] = useState(''); const [rawSelections, setSelections] = useState<Selection[]>(() => {
    return cards.flatMap(card => {
      const initialDefault=globalFilters.find(item=>matchesDefault(card,item));
      if (initialDefault) {
        if (initialDefault.mode==='value') return initialDefault.value ? [{sourceCardId:card.id,value:initialDefault.value}] : [];
        const yearMode=initialDefault.mode==='year'||initialDefault.mode==='current_year';
        const period=initialDefault.mode==='current_month'||initialDefault.mode==='current_year' ? currentMonth() : initialDefault.value;
        const result=periodSelection(card.id,period,yearMode);
        return result ? [result] : [];
      }
      const initialDate = card.chart.config.chart_type === 'filter_date' &&
        (card.control || card.chart.config.properties?.dateMode === 'month') && periodSelection(card.id,currentMonth(),card.control==='year');
      return initialDate ? [initialDate] : [];
    });
  });
  // Separate month/year controls based on the same saved chart use one calendar.
  // Keep the original selections for clearing or unbinding either control.
  const selections = useMemo(() => rawSelections.map(selection => {
    const card=cards.find(c=>c.id===selection.sourceCardId);
    if (!card || card.chart.config.chart_type!=='filter_date' || 'value' in selection || !selection.from) return selection;
    const isYear=card.control==='year';
    if (!isYear && card.control!=='month' && card.chart.config.properties?.dateMode!=='month') return selection;
    const peer=cards.find(c=>c.pageId===card.pageId && c.chart.chart_id===card.chart.chart_id && c.id!==card.id &&
      (isYear ? c.control==='month' || (!c.control && c.chart.config.properties?.dateMode==='month') : c.control==='year'));
    const other=peer && rawSelections.find(s=>s.sourceCardId===peer.id);
    if (!other || 'value' in other || !other.from) return selection;
    const month=(isYear ? other.from : selection.from).slice(4,7);
    const year=(isYear ? selection.from : other.from).slice(0,4);
    return periodSelection(card.id,year+month) ?? selection;
  }),[cards,rawSelections]);
  const [steps, setSteps] = useState<Record<string,DrillStep[]>>({});
  const [search, setSearch] = useState(''); const [name, setName] = useState(initial?.name ?? 'Dashboard baru');
  const { isLight } = useTheme();
  const [appearance, setAppearance] = useState<'standard' | 'cosmic'>(initial?.document.style.appearance ?? 'standard');
  const [backgroundMode, setBackgroundMode] = useState<'theme'|'custom'>(initial?.document.style.background === 'theme' ? 'theme' : 'custom');
  const [customBg, setBg] = useState<string | null>(initial?.document.style.background === 'theme' ? null : initial?.document.style.background ?? null);
  const [customText, setTextColor] = useState<string | null>(initial?.document.style.textColor ?? null);
  const bg = customBg ?? (isLight ? '#f4faff' : '#081522');
  const textColor = customText ?? (isLight ? '#15374c' : '#e9f4ff');
  const pageCards = useMemo(() => cards.filter(card => card.pageId === activePage), [cards, activePage]);
  const pageFrames = useMemo(() => frames.filter(frame => frame.pageId === activePage), [frames, activePage]);
  const pageBlocks = useMemo(() => blocks.filter(block => block.pageId === activePage), [blocks, activePage]);
  const grouped = useMemo(() => new Set(blocks.flatMap(b => b.sources ?? [])), [blocks]);
  const gridCards = pageCards.filter(card => !grouped.has(card.id));
  const header = pageBlocks.find(b => templates.get(b.id)?.header);
  const templateViews = [...new Set(pageBlocks.flatMap(b => templates.get(b.id)?.views ?? []))];
  // The legacy comparison dashboard now uses its legacy KPI layout only.
  // Keep the saved template intact and preserve view selection for other dashboards.
  const legacyComparison = initial?.name?.trim().toLocaleLowerCase() === 'daily tracking · perbandingan legacy' &&
    templateViews.includes('KPI legacy') && templateViews.includes('KPI transaksi');
  const views = legacyComparison ? templateViews.filter(item => item !== 'KPI transaksi') : templateViews;
  const [activeView,setActiveView] = useState('');
  const view = views.includes(activeView) ? activeView : views[0];
  const companyPage=pageCards.some(c=>c.report && c.report!=='healthcare') && pageCards.every(c=>c.report) && !pageBlocks.length;
  const reportSite=(values:Selection[],card?:Card)=>{
    const filter=pageCards.find(c=>c.report==='healthcare' && (!card || c.id===card.id || c.mappings.some(m=>m.targetCardId===card.id && m.targetColumn==='HealthcareID')));
    const selected=values.find(v=>v.sourceCardId===filter?.id);
    return selected && 'value' in selected?selected.value:'';
  };
  const [edit, setEdit] = useState(!readOnly && (startInEditor || (!header && !companyPage)));
  const [focusCanvas, setFocusCanvas] = useState(false);
  const { layoutRef, viewportRef, sceneRef, scale, viewportStyle, sceneStyle } = useDashboardCanvasFit(edit && !focusCanvas);
  const preview = !edit && (!!header || companyPage);
  const occupied = [...gridCards, ...pageFrames, ...pageBlocks];
  const activeSlots = new Set(pageBlocks.flatMap(block=>Object.entries(block.slots ?? {})
    .filter(([,id])=>selections.some(s=>s.sourceCardId===id && ('value' in s ? s.value : s.from||s.to))).map(([name])=>name)));
  const [error, setError] = useState(''); const [busy, setBusy] = useState('');
  const [addingFrame, setAddingFrame] = useState('');
  const [replaceNotice, setReplaceNotice] = useState('');
  const [imageLoading, setImageLoading] = useState(false);
  const [dropY, setDropY] = useState<number | null>(null);
  const [nativeGap, setNativeGap] = useState<LayoutItem | null>(null);
  const dashboardDocument = useMemo<DashboardDocument>(() => ({version:2,...(presentation.length?{presentation}:{}),...(globalFilters.some(f=>f.dataset_id && f.column) ? {global_filters:globalFilters.filter(f=>f.dataset_id && f.column)} : {}),pages,cards:cards.filter(card=>!card.report).map(card=>({...storedLayout(card),chart_id:card.chart.chart_id})),
    ...(cards.some(card=>card.report)?{company_panels:cards.flatMap(card=>card.report?[{...storedLayout(card),report:card.report}]:[])}:{}),frames:frames.map(frame => ({id:frame.id,page_id:frame.pageId,x:frame.x,y:frame.y,w:frame.w,h:frame.h})),blocks:blocks.map(block => ({id:block.id,page_id:block.pageId,x:block.x,y:block.y,w:block.w,h:block.h,kind:block.kind,text:block.text,image:block.image,alt:block.alt,color:block.color,font_size:block.fontSize,align:block.align,
    ...(block.slots ? {slots:block.slots} : {})})),style:{background:backgroundMode==='theme' ? 'theme' : bg,textColor,...(appearance === 'cosmic' ? {appearance: 'cosmic' as const} : {})}}),[pages,cards,frames,blocks,bg,backgroundMode,textColor,appearance,globalFilters,presentation]);
  const fingerprint = useMemo(() => dashboardFingerprint(name,dashboardDocument),[name,dashboardDocument]);
  const [baseline, setBaseline] = useState<string | null>(() => initial ? fingerprint : null);
  const [saving, setSaving] = useState(false);
  const [savedMessage, setSavedMessage] = useState('');
  const dirty = baseline !== null ? fingerprint !== baseline : presentation.length > 0 || pages.length > 1 || pages[0].name !== 'Halaman 1' || cards.length > 0 || frames.length > 0 || blocks.length > 0 || name !== 'Dashboard baru' || customBg !== null || backgroundMode !== 'custom' || customText !== null || appearance !== 'standard';
  const save = async () => {
    if (!onSave || saving || busy || imageLoading) return;
    for(const config of presentation){
      const issue=aliasIssue(plotList(config,cards));
      if(issue){setError((pages.find(p=>p.id===config.page_id)?.name??'')+' — '+issue);return;}
    }
    if (globalFilters.some(f => !f.dataset_id || !f.column || (f.mode === 'month' && (!f.value || !monthRange(f.value))) || (f.mode === 'year' && (!/^\d{4}$/.test(f.value) || +f.value < 1 || +f.value > 9998)) || f.value === '(NULL)')) { setError('Lengkapi dataset, field dan nilai awal yang valid sebelum menyimpan.'); return; }
    if (globalFilters.some((item,index)=>globalFilters.findIndex(other=>other.dataset_id===item.dataset_id && other.column===item.column && ((other.mode==='value')===(item.mode==='value')) && ((other.mode==='year'||other.mode==='current_year')===(item.mode==='year'||item.mode==='current_year'))) !== index)) { setError('Hapus nilai awal ganda untuk dataset, field, dan jenis periode yang sama.'); return; }
    if (!name.trim() || pages.some(page => !page.name.trim())) { setError('Isi nama dashboard dan setiap halaman sebelum menyimpan.'); return; }
    if (cards.some(card => card.mappings.some(mapping => !mapping.targetCardId || !mapping.targetColumn) || card.drillPath.some(column => !column))) { setError('Lengkapi atau hapus pemetaan filter dan tingkat drill-down yang kosong.'); return; }
    const overlapPage = pages.find(page => gridCollisions([...cards,...frames,...blocks].filter(item => item.pageId === page.id && !grouped.has(item.id)).map(item => ({i:item.id,x:item.x,y:item.y,w:item.w,h:item.h}))).length > 0);
    if (overlapPage) { setActivePage(overlapPage.id); setEdit(true); setError('Ada komponen yang bertumpuk. Pilih “Rapikan layout” sebelum menyimpan.'); return; }
    setSaving(true); setError(''); setSavedMessage('');
    try { await onSave(name,dashboardDocument); setBaseline(fingerprint); setSavedMessage('Dashboard tersimpan.'); await backToCatalog(); }
    catch (err) { setError(err instanceof Error && err.message === 'DASHBOARD_VERSION_CONFLICT' ? 'Dashboard telah diubah di tempat lain. Buka ulang sebelum menyimpan.' : `Dashboard belum tersimpan: ${err instanceof Error ? err.message : 'DASHBOARD_SERVICE_UNAVAILABLE'}`); }
    finally { setSaving(false); }
  };
  useEffect(() => { onDirtyChange?.(dirty); return () => onDirtyChange?.(false); }, [dirty, onDirtyChange]);
  useEffect(() => { const warn = (event: BeforeUnloadEvent) => { if (dirty) {event.preventDefault(); event.returnValue = ''; } }; window.addEventListener('beforeunload', warn); return () => window.removeEventListener('beforeunload', warn); }, [dirty]);
  useEffect(() => { if (readOnly) return;
    if (organization) { setCatalog(Object.values(organization.charts).map(item=>item.chart)); return; }
    const controller = new AbortController(); request<SavedChart[]>('', 'GET', undefined, controller.signal, nativeDraft ? '/voice-api/api/studio/native-charts' : undefined).then(setCatalog).catch(e => { if (!controller.signal.aborted) setError(`Chart Library: ${e.message}`); }); return () => controller.abort(); }, [readOnly, nativeDraft, organization]);
  useEffect(() => {
    const syncFullscreen = () => setFullscreen(document.fullscreenElement === editorRef.current);
    document.addEventListener('fullscreenchange', syncFullscreen);
    return () => document.removeEventListener('fullscreenchange', syncFullscreen);
  }, []);
  const toggleFullscreen = async () => {
    try {
      if (document.fullscreenElement === editorRef.current) await document.exitFullscreen();
      else if (!document.fullscreenElement && editorRef.current?.requestFullscreen) await editorRef.current.requestFullscreen();
      else throw new Error('FULLSCREEN_UNAVAILABLE');
    } catch { setError('Layar penuh tidak tersedia. Periksa izin browser lalu coba lagi.'); }
  };
  const backToCatalog = async () => {
    if (document.fullscreenElement === editorRef.current) {
      try { await document.exitFullscreen(); }
      catch { setError('Tidak dapat keluar dari layar penuh. Gunakan tombol Esc lalu coba lagi.'); return; }
    }
    onBack?.();
  };
  const interactions = useMemo(() => {
    const applied = new Set<string>();
    const existing = cards.map(c => ({sourceCardId:c.id, mappings:c.mappings.filter(m => {
      if (!m.targetCardId || !m.targetColumn) return false;
      if (c.chart.config.chart_type !== 'filter_date') return true;
      const period = selections.find(s => s.sourceCardId === c.id);
      if (!period || 'value' in period) return true;
      const key = JSON.stringify([m.targetCardId, m.targetColumn, period.from, period.to]);
      if (applied.has(key)) return false;
      applied.add(key);
      return true;
    })}));
    return existing;
  }, [cards,selections]);
  const selected = cards.find(c => c.id === selectedId);
  const selectedBlock = blocks.find(block => block.id === selectedId);
  const currentSlot = selectedBlock && slotTarget?.block===selectedBlock.id ? {block:selectedBlock,name:slotTarget.name} : undefined;
  const updateBlock = (id: string, change: Partial<ContentBlock>) => setBlocks(old => old.map(block => block.id === id ? { ...block, ...change } : block));
  const update = (id: string, fn: (card: Card) => Card) => setCards(previous => previous.map(c => c.id === id ? fn(c) : c));
  const [replaceTarget, setReplaceTarget] = useState('');
  const bottom = occupied.reduce((value, item) => Math.max(value, item.y + item.h), 0);
  // Returning sources to the grid keeps chart IDs and both directions of filter mappings intact.
  const releaseSources = (block: ContentBlock, keep: string[] = []) => {
    const ids = (block.sources ?? []).filter(id => !keep.includes(id));
    if (!ids.length) return;
    const width = Math.floor(12 / Math.min(ids.length,3));
    setCards(old => old.map(card => {
      const index = ids.indexOf(card.id);
      return index < 0 ? card : {...card, x:(index%3) * width, w:width, y:bottom+Math.floor(index/3)*5, h:5};
    }));
    setReplaceNotice('Chart sumber dikembalikan ke bagian bawah kanvas beserta pemetaannya.');
  };
  const bindSlots = (block: ContentBlock, slots:Record<string,string>, text=block.text) => {
    const sources = Object.values(slots);
    releaseSources(block, sources);
    updateBlock(block.id, {text,slots,sources});
    setSlotTarget(null);
  };
  const bindSlot = (block:ContentBlock, name:string, cardId:string) => {
    const slots = {...block.slots};
    if (cardId) slots[name]=cardId;
    else delete slots[name];
    bindSlots(block,slots);
  };
  const discardCard = (id: string) => {
    chartCache.current.delete(id);
    setCards(old => old.filter(c => c.id !== id).map(c => ({...c,mappings:c.mappings.filter(m => m.targetCardId !== id)})));
    setSelections(old => old.filter(s => s.sourceCardId !== id));
    setSteps(old => {const next={...old}; delete next[id]; return next;});
  };
  const add = async (id: string, frameId?: string, replaceId?: string, drop?: {x:number; y:number},
    presentation?:FilterControl, slot?:{block:ContentBlock;name:string}) => {
    if (busy) return;
    setSlotTarget(null);
    const replacing = pageCards.find(item => item.id === replaceId);
    const replacingBlock = pageBlocks.find(b => b.id === replaceId);
    const destination = slot ? undefined : replacingBlock ?? pageFrames.find(item => item.id === (replaceId ? '' : frameId ?? selectedFrame));
    if (replaceId && !replacing && !replacingBlock) return;
    if (!replacing && !destination && cards.length+blocks.length+frames.length>=40) {
      setError('Maksimal 40 komponen. Gunakan chart yang sudah ada di kanvas.'); return;
    }
    setAddingFrame(slot?.block.id ?? replacing?.id ?? destination?.id ?? ''); setBusy(id); setError(''); setReplaceNotice('');
    try {
      if (organization && !organization.charts[id]) throw Error('Chart tidak tersedia.');
      const chart = organization ? organization.charts[id].chart : await request<SavedChart>(`/${encodeURIComponent(id)}`, 'GET', undefined, undefined, nativeDraft ? '/voice-api/api/studio/native-charts' : undefined);
      const schema = organization ? organization.charts[id] : await request<{columns:Column[]}>(`/datasets/${encodeURIComponent(chart.config.dataset_id)}/columns?kind=${encodeURIComponent(chart.config.dataset_kind)}`, 'GET', undefined, undefined, nativeDraft ? '/voice-api/api/studio/native-chart-query' : undefined);
      const availableColumns = chartColumns(chart.config, schema.columns);
      const control = validControl(chart,presentation);
      if (presentation && !control) throw Error('Jenis chart tidak sesuai dengan filter.');
      const initializeDate = (cardId:string) => {
        const range = chart.config.chart_type === 'filter_date' && (control || chart.config.properties?.dateMode==='month')
          ? periodSelection(cardId,currentMonth(),control==='year') : null;
        setSelections(previous => [...previous.filter(s=>s.sourceCardId!==cardId), ...(range ? [range] : [])]);
      };
      if (replacing) {
        const kind = chart.config.chart_type;
        const columnAllowed = (name: string, sourceKind: string) => {
          const column = availableColumns.find(item => item.name === name);
          return !!column && (sourceKind !== 'filter_date' || dateColumn(column.type));
        };
        const outgoing = kind === 'kpi' || chart.config.panel ? [] : replacing.mappings.filter(mapping => {
          if (!mapping.targetCardId || !mapping.targetColumn || kind !== 'filter_date') return true;
          const target = cards.find(item => item.id === mapping.targetCardId);
          return !!target?.columns.some(column => column.name === mapping.targetColumn && dateColumn(column.type));
        });
        const drillPath = !chart.config.panel && !kind.startsWith('filter_') && kind !== 'kpi' && replacing.drillPath.every(name => !name || availableColumns.some(column => column.name === name)) ? replacing.drillPath : [];
        const incomingInvalid = cards.some(item => item.id !== replacing.id && item.mappings.some(mapping => mapping.targetCardId === replacing.id && !!mapping.targetColumn && !columnAllowed(mapping.targetColumn, item.chart.config.chart_type)));
        const adjusted = incomingInvalid || outgoing.length !== replacing.mappings.length || drillPath.length !== replacing.drillPath.length;
        chartCache.current.delete(replacing.id);
        setCards(previous => previous.map(item => item.id === replacing.id
          ? { ...item, chart, control, columns: availableColumns, title: chart.name, mappings: outgoing, drillPath }
          : { ...item, mappings: item.mappings.filter(mapping => mapping.targetCardId !== replacing.id || !mapping.targetColumn || columnAllowed(mapping.targetColumn, item.chart.config.chart_type)) }));
        if (replacing.chart.chart_id !== id || (control!==replacing.control && (control==='year' || replacing.control==='year'))) initializeDate(replacing.id);
        setSteps(previous => { const next = { ...previous }; delete next[replacing.id]; return next; });
        setSelectedFrame(''); setSelectedId(replacing.id);
        setReplaceNotice(adjusted ? 'Chart diganti. Pemetaan atau drill-down yang tidak sesuai telah dihapus; periksa pengaturan interaksi.' : 'Chart berhasil diganti.');
        return;
      }
      if (replacingBlock) {
        releaseSources(replacingBlock);
        setBlocks(old => old.filter(b => b.id !== replacingBlock.id));
      }
      const filter = chart.config.chart_type.startsWith('filter_');
      const frame = slot ? {...slot.block, id:crypto.randomUUID()} : destination ?? placeItem(filter ? 3 : 6, filter ? 4 : 6, drop);
      if (!frame) return;
      const {id:cardId, x, y, w, h} = frame;
      const mappings = filter && (slot || control) ? pageCards.filter(target =>
        !isFilter(target) && target.chart.config.dataset_id === chart.config.dataset_id &&
        target.chart.config.dataset_kind === chart.config.dataset_kind &&
        target.columns.some(col=>col.name===chart.config.dimension && (chart.config.chart_type!=='filter_date' || dateColumn(col.type)))
      ).map(target=>({targetCardId:target.id,targetColumn:chart.config.dimension})) : [];
      if (filter && (slot || control)) setReplaceNotice(mappings.length
        ? `Filter terhubung ke ${mappings.length} chart dengan dataset dan kolom yang sama. Pemetaan dapat diubah di Pengaturan.`
        : 'Pilih chart tujuan dan kolom filter di Pengaturan.');
      const card: Card = {organizationQuery:organization?.query,pageId:activePage, control, id:cardId, x, y, w, h, chart, columns:availableColumns,
        title:chart.name, background:isLight ? '#ffffff' : '#102333', mappings, drillPath:[]};
      // When a panel is added after its filters, use the same default mapping
      // as when the filters are added last. Existing cards stay untouched.
      const matching = hasPanelHeader(chart.config) ? pageCards.filter(c => isFilter(c) && c.mappings.length < 40 &&
        c.chart.config.dataset_id === chart.config.dataset_id &&
        c.chart.config.dataset_kind === chart.config.dataset_kind &&
        availableColumns.some(col=>col.name===c.chart.config.dimension &&
          (c.chart.config.chart_type!=='filter_date' || dateColumn(col.type)))
      ) : [];
      setCards(previous => [...previous.map(c => matching.some(f=>f.id===c.id)
        ? {...c,mappings:[...c.mappings,{targetCardId:cardId,targetColumn:c.chart.config.dimension}]} : c), card]);
      if (matching.length) setReplaceNotice('Grafik terhubung ke filter dengan dataset dan kolom yang sama. Pemetaan dapat diubah di Pengaturan.');
      initializeDate(cardId);
      if (slot) bindSlot(slot.block,slot.name,cardId);
      if (destination) setFrames(previous => previous.filter(item => item.id !== destination.id));
      setSelectedFrame(''); setSelectedId(card.id);
    } catch (e) { setError(`Chart tidak dapat ditambahkan: ${e instanceof Error ? e.message : 'CHART_ERROR'}`); }
    finally { setBusy(''); setAddingFrame(''); }
  };
  const rowHeight = appearance === 'cosmic' ? 42 : 64;
  const rowPitch = rowHeight + 12;
  // Stack only the rendered organization view. Leave stored 12-column positions untouched.
  const [stacked,setStacked]=useState(false);
  useEffect(()=>{
    if (!organization || edit) return;
    const media=window.matchMedia('(max-width: 700px)');
    const sync=()=>setStacked(media.matches);
    sync();
    media.addEventListener('change',sync);
    return ()=>media.removeEventListener('change',sync);
  },[organization,edit]);
  const layout = [...gridCards, ...(edit ? pageFrames : []), ...pageBlocks].map(c => ({
    i:c.id, x:c.x, y:c.y, w:c.w, h:c.h, minW:1, minH:2, maxH:100,
  }));
  if (organization && !edit && stacked) {
    let y=0;
    for(const item of layout.sort((a,b)=>a.y-b.y||a.x-b.x)) {
      item.x=0; item.w=12; item.y=y;
      y+=item.h;
    }
  }
  const canvasPoint = (element: HTMLElement, clientX: number, clientY: number) => {
    const grid = element.querySelector<HTMLElement>('.dd-grid') ?? element;
    const rect = grid.getBoundingClientRect();
    const left = (clientX - rect.left) / scale;
    const top = (clientY - rect.top) / scale;
    const columnPitch = Math.max(1, (grid.clientWidth - 12) / 12);
    return { x: Math.max(0, Math.min(11.999, (left - 12) / columnPitch)), y: Math.max(0, (top - 12) / rowPitch) };
  };
  const applyLayout = (items: readonly LayoutItem[], previous: readonly LayoutItem[] = layout) => {
    if (items.some(item => item.y > 1000) || !canApplyGridLayout(previous,items)) { setError('Posisi tersebut menyebabkan layout bertumpuk. Coba posisi lain.'); return; }
    setCards(prev => prev.map(c => {const item = items.find(i => i.i === c.id); return item ? {...c, x:item.x,y:item.y,w:item.w,h:item.h} : c; }));
    setFrames(prev => prev.map(c => {const item = items.find(i => i.i === c.id); return item ? {...c, x:item.x,y:item.y,w:item.w,h:item.h} : c; }));
    setBlocks(prev => prev.map(c => {const item = items.find(i => i.i === c.id); return item ? {...c, x:item.x,y:item.y,w:item.w,h:item.h} : c; }));
  };
  const reflowAfterRemoval = (id: string) => {
    const remaining = layout.filter(item => item.i !== id);
    applyLayout(reflowGridRows(remaining), remaining);
    setGridRevision(value => value + 1);
  };
  const dragIntent = (id: string, event: Event, before: readonly LayoutItem[]) => {
    const grid = editorRef.current?.querySelector<HTMLElement>('.dd-grid');
    const touch = 'changedTouches' in event ? (event as TouchEvent).changedTouches[0] : null;
    const point = touch || ('clientX' in event ? event as MouseEvent : null);
    if (!grid || !point || !before.length) return null;
    const rect = grid.getBoundingClientRect();
    if (point.clientX < rect.left || point.clientX > rect.right || point.clientY < rect.top || point.clientY > rect.bottom) return null;
    const { x, y } = canvasPoint(grid, point.clientX, point.clientY);
    return gridDropIntent(before, id, x, y);
  };
  const finishDrag = (id: string, event: Event) => {
    const before = dragBeforeRef.current;
    dragBeforeRef.current = [];
    if (!before.length) return;
    const intent = dragIntent(id, event, before);
    const moved = intent ? moveGridItem(before, id, intent) : null;
    if (!moved) {
      if (intent) setError('Slot tidak dapat ditempatkan di posisi tersebut. Coba tepi atau baris lain.');
      applyLayout(before); return;
    }
    applyLayout(moved);
  };
  const insertPreset = (presetId: string, y: number, x?: number) => {
    const preset = FRAME_PRESETS.find(item => item.id === presetId);
    if (!preset || busy || cards.length + frames.length + blocks.length + preset.widths.length > 40) return;
    if (x !== undefined && isFreeGap(layout, x, y)) {
      const space = findFreePlacement(layout, {i:'new',x:0,y:0,w:12,h:frameHeight}, x, y);
      const widths = space && fitPresetWidths(preset.widths, space.w);
      if (!space || !widths) { setError('Ruang kosong terlalu kecil untuk layout ini. Coba slot lain atau perbesar ruangnya.'); return; }
      let left = space.x;
      const newFrames = widths.map(width => { const frame = {id:crypto.randomUUID(),pageId:activePage,x:left,y:space.y,w:width,h:space.h}; left += width; return frame; });
      setFrames(old => [...old, ...newFrames]);
      setSelectedId(''); setSelectedFrame(''); setDropY(null); setNativeGap(null); return;
    }
    const result = insertFrameRow(preset.widths, occupied, frameHeight, y, () => crypto.randomUUID());
    const positions = new Map(result.items.map(item => [item.id, item.y]));
    setCards(old => old.map(card => ({ ...card, y: positions.get(card.id) ?? card.y })));
    setFrames(old => [...old.map(frame => ({ ...frame, y: positions.get(frame.id) ?? frame.y })), ...result.frames.map(frame => ({ ...frame, pageId: activePage }))]);
    setBlocks(old => old.map(block => ({ ...block, y: positions.get(block.id) ?? block.y })));
    setSelectedId(''); setSelectedFrame(''); setDropY(null);
  };
  const placeItem = (height: number, width: number, drop?: {x:number; y:number}): Frame | null => {
    if (!drop) return {id:crypto.randomUUID(), x:0, y:bottom, w:width, h:height};
    if (isFreeGap(layout, drop.x, drop.y)) {
      const gap = findFreePlacement(layout, {i:'new',x:0,y:0,w:width,h:height}, drop.x, drop.y);
      if (!gap) {setError('Ruang kosong terlalu kecil untuk komponen ini.'); return null;}
      return {id:crypto.randomUUID(), x:gap.x, y:gap.y, w:gap.w, h:gap.h};
    }
    const inserted = insertFrameRow([12], occupied, height, drop.y, () => crypto.randomUUID());
    const positions = new Map(inserted.items.map(item => [item.id, item.y]));
    setCards(old => old.map(card => ({ ...card, y: positions.get(card.id) ?? card.y })));
    setFrames(old => old.map(frame => ({ ...frame, y: positions.get(frame.id) ?? frame.y })));
    setBlocks(old => old.map(block => ({ ...block, y: positions.get(block.id) ?? block.y })));
    return {...inserted.frames[0], w:width};
  };
  const addContent = (choice: PaletteKind, targetId?: string, drop?: {x:number; y:number}) => {
    const kind = choice; setSlotTarget(null);
    const replacingBlock = pageBlocks.find(b => b.id === targetId);
    const replacingCard = gridCards.find(c => c.id === targetId);
    const destination = replacingBlock ?? replacingCard ?? pageFrames.find(frame => frame.id === (targetId ?? selectedFrame));
    if (busy) return;
    if (!destination && cards.length + frames.length + blocks.length >= 40) {setError('Maksimal 40 komponen. Ganti komponen atau isi slot yang ada.'); return;}
    const frame = destination ?? placeItem(kind === 'image' ? 5 : 3, 12, drop);
    if (!frame) return;
    if (replacingCard) discardCard(replacingCard.id);
    if (replacingBlock?.kind === kind) {
      setSelectedId(replacingBlock.id); setSelectedFrame(''); return;
    }
    if (replacingBlock) releaseSources(replacingBlock);
    const {id, x:left, y:top, w, h} = frame;
    const block: ContentBlock = {id, x:left, y:top, w, h, pageId:activePage, kind, text:'', image:'', alt:'', color:textColor, fontSize:24, align:'left'};
    if (kind === 'text') block.text = 'Tulis judul atau keterangan';
    if (kind === 'html') {
      block.text = BLANK_TEMPLATE; block.sources=[]; block.slots={};
      setReplaceNotice('Klik dua kali template untuk mengedit HTML atau pilih slot untuk mengisinya dari Chart Library.');
    }
    setBlocks(old => [...old.filter(b => b.id !== id), block]);
    if (destination) setFrames(old => old.filter(item => item.id !== destination.id));
    setSelectedFrame(''); setSelectedId(frame.id); setDropY(null); setNativeGap(null);
  };
  const uploadImage = (id: string, file?: File) => {
    if (!file) return;
    if (!['image/png', 'image/jpeg', 'image/webp', 'image/gif'].includes(file.type) || file.size > 2 * 1024 * 1024) {
      setError('Pilih gambar PNG, JPG, WebP, atau GIF dengan ukuran maksimal 2 MB.'); return;
    }
    const reader = new FileReader();
    setImageLoading(true);
    reader.onload = () => { if (typeof reader.result === 'string') updateBlock(id, { image: reader.result }); };
    reader.onerror = () => setError('Gambar tidak dapat dibaca. Silakan pilih kembali.');
    reader.onloadend = () => setImageLoading(false);
    try { reader.readAsDataURL(file); }
    catch { setImageLoading(false); setError('Gambar tidak dapat dibaca. Silakan pilih kembali.'); }
  };
  const switchPage = (id: string) => { if (busy) return; pageCards.forEach(card => chartCache.current.delete(card.id)); setActivePage(id); setActiveView(''); setSlotTarget(null); setSelectedId(''); setSelectedFrame(''); setDropY(null); setNativeGap(null); };
  const addPage = () => { if (busy || pages.length >= 12) return; let number = 1; while (pages.some(page => page.name === `Halaman ${number}`)) number++; const page = { id: crypto.randomUUID(), name: `Halaman ${number}` }; setPages(old => [...old, page]); switchPage(page.id); };
  const removePage = () => {
    if (busy || pages.length <= 1) return;
    const { removedIds: ids } = removePageCardReferences(cards, activePage);
    setConfirmPageRemoval(false);
    setCards(old => removePageCardReferences(old, activePage).cards);
    setFrames(old => old.filter(frame => frame.pageId !== activePage));
    setBlocks(old => old.filter(block => block.pageId !== activePage));
    setSelections(old => old.filter(selection => !ids.has(selection.sourceCardId)));
    setSteps(old => Object.fromEntries(Object.entries(old).filter(([id]) => !ids.has(id))));
    setPages(old => old.filter(item => item.id !== activePage));
    switchPage(pages.find(item => item.id !== activePage)!.id);
  };
  const setSelection = useCallback((cardId: string, selection: Selection | null) => {
    setSelections(old => [...old.filter(s => s.sourceCardId !== cardId), ...(selection ? [selection] : [])]);
  }, []);
  const drillTo = useCallback((cardId: string, path: DrillStep[]) => {
    setSteps(old => ({ ...old, [cardId]: path }));
  }, [setSteps]);
  const remove = (id: string) => { reflowAfterRemoval(id); discardCard(id); setSelectedId(''); };
  const removeBlock = (block: ContentBlock) => {
    releaseSources(block);
    reflowAfterRemoval(block.id);
    setBlocks(old => old.filter(item => item.id !== block.id));
    setSelectedId('');
  };
  // The middle of an existing item replaces it. Keep the upper and lower edges
  // available for inserting rows with the existing native palette drag.
  const replacement = (id: string) => {
    const hasSlots = !!templates.get(id)?.slots.length;
    const accepts = (e: DragEvent) => {
      if (!edit || busy) return false;
      if (!e.dataTransfer.types.includes('text/x-core-content') && !e.dataTransfer.types.includes('text/x-core-chart')) return false;
      const rect = e.currentTarget.getBoundingClientRect();
      const part = (e.clientY - rect.top) / rect.height;
      return part >= .2 && part <= .8;
    };
    return {
      onDragOver(e: DragEvent) {
        if (!accepts(e)) {setReplaceTarget(''); return;}
        e.preventDefault(); e.stopPropagation(); e.dataTransfer.dropEffect='copy';
        setReplaceTarget(hasSlots && e.dataTransfer.types.includes('text/x-core-chart') ? '' : id);
        setDropY(null); setNativeGap(null);
      },
      onDragLeave(e: DragEvent) {
        if (!(e.relatedTarget instanceof Node) || !e.currentTarget.contains(e.relatedTarget)) setReplaceTarget('');
      },
      onDrop(e: DragEvent) {
        setReplaceTarget('');
        if (!accepts(e)) return;
        const kind = e.dataTransfer.getData('text/x-core-content');
        const chart = e.dataTransfer.getData('text/x-core-chart');
        e.preventDefault(); e.stopPropagation();
        if (CONTENT_TYPES.some(item => item.kind === kind)) addContent(kind as PaletteKind, id);
        else if (chart && hasSlots) {
          setSelectedId(id); setSelectedFrame('');
          setReplaceNotice('Lepas tepat di slot HTML untuk mengisi atau mengganti chart. Gunakan Ganti komponen untuk mengganti seluruh template.');
        } else if (chart) void add(chart, undefined, id, undefined,draggedControl(e.dataTransfer));
      },
    };
  };
  const replaceMenu = (id: string, current?: ContentKind) => <label>Ganti komponen
    <select aria-label="Ganti komponen" value="" disabled={!!busy} onChange={e => {
      const value = e.target.value;
      if (value.startsWith('chart:')) void add(value.slice(6), undefined, id);
      else if (CONTENT_TYPES.some(c => c.kind === value)) addContent(value as PaletteKind, id);
    }}>
      <option value="">Pilih pengganti…</option>
      <optgroup label="Konten">{CONTENT_TYPES.filter(c => c.kind !== current).map(c => <option key={c.kind} value={c.kind}>{c.label}</option>)}</optgroup>
      <optgroup label="Chart Library">{catalog.map(c => <option key={c.chart_id} value={'chart:'+c.chart_id}>{c.name}</option>)}</optgroup>
    </select>
  </label>;
  const putChart = (block:ContentBlock, name:string, id:string, control?:FilterControl) => {
    const previous=block.slots?.[name];
    // A chart already on this canvas has an instance with mappings. Reuse it
    // for an empty slot instead of creating a second disconnected filter.
    const existing=!previous && gridCards.find(c=>c.chart.chart_id===id && (!c.control || c.control===control));
    if (existing) {
      setReplaceNotice('Chart dari kanvas dipindahkan ke slot beserta pemetaannya.');
      if (control) update(existing.id,c=>({...c,control:validControl(c.chart,control)}));
      if (control==='year') setSelection(existing.id,periodSelection(existing.id,currentMonth(),true));
      bindSlot(block,name,existing.id);
      setSelectedId(existing.id); setSelectedFrame('');
      return;
    }
    void add(id,undefined,previous,undefined,control,{block,name});
  };
  const addFromLibrary = (id:string,control?:FilterControl) => {
    if (currentSlot) putChart(currentSlot.block,currentSlot.name,id,control);
    else void add(id,undefined,undefined,undefined,control);
  };
  const chooseSlot = (block:ContentBlock,name:string) => {
    setSelectedFrame(''); setSelectedId(block.id); setFocusCanvas(false);
    setSlotTarget({block:block.id,name}); setPalette('chart'); setReplaceNotice('');
  };
  const renderCard = (card:Card, embedded=false) => {
    if(card.report)return <ReportCard report={card.report} id={card.id} site={reportSite(selections,card)} select={setSelection} revision={gridRevision}/>;
    const source={card,interactions,selections,cache:chartCache,revision:gridRevision,nativeDraft,viewerDashboardId,steps:steps[card.id]??noSteps};
    const config=card.chart.config;
    const custom=validControl(card.chart,card.control);
    if ((embedded || custom) && config.chart_type==='filter_date' && (custom || config.properties?.dateMode==='month')) {
      return <div className="dd-daily-controls"><PeriodFilter id={card.id} selections={selections} control={custom} select={setSelection}/></div>;
    }
    if (custom==='healthcare' || (embedded && config.chart_type==='filter_dropdown' && /healthcare|clinic|klinik/i.test(config.dimension))) {
      return <div className="dd-daily-controls"><HealthcareFilter key={card.id} source={source} select={setSelection}/></div>;
    }
    const body = <ChartCard {...source} compact={appearance==='cosmic'} select={setSelection} drillTo={drillTo}/>;
    return embedded ? <div className={hasPanelHeader(card.chart.config)?"dd-card dd-panel-card":"dd-card"} style={{background:card.backgroundMode==='theme'?'var(--core-panel)':card.background,...(card.backgroundMode ? {'--dd-card-background':card.backgroundMode==='theme'?'var(--core-panel)':card.background} as React.CSSProperties : {}),color:textColor}}>
      <div className="dd-card-head"><strong>{card.title}</strong></div>{body}
    </div> : body;
  };
  const renderComponent = (block:ContentBlock) => {
    const template=templates.get(block.id)!;
    const body = <div className="dd-html-body daily-tracking-root font-mono">
      {renderTemplate(template, name => {
        const card=pageCards.find(c=>c.id===block.slots?.[name]);
        if (!card && !edit) return null;
        const key=block.id+':'+name;
        const active=hoverSlot===key || (currentSlot?.block.id===block.id && currentSlot.name===name);
        return <div data-template-slot={name} className={`dd-template-slot${active?' is-target':''}${card?' is-bound':''}`} onContextMenu={e=>{if(edit && card){e.preventDefault();e.stopPropagation();setSelectedId(card.id);setSelectedFrame('');setContextMenu({id:card.id,x:e.clientX,y:e.clientY});}}} onDoubleClick={e=>{if(edit && card){e.preventDefault();e.stopPropagation();setSelectedId(card.id);setSelectedFrame('');setContextMenu(null);setSettingsOpen(true);}}}
          onDragOver={e=>{
            if (!edit || busy || !e.dataTransfer.types.includes('text/x-core-chart')) return;
            e.preventDefault(); e.stopPropagation(); e.dataTransfer.dropEffect='copy'; setHoverSlot(key);
            setReplaceTarget(''); setDropY(null); setNativeGap(null);
          }} onDragLeave={e=>{if (!(e.relatedTarget instanceof Node) || !e.currentTarget.contains(e.relatedTarget)) setHoverSlot('');}}
          onDrop={e=>{
            const id=e.dataTransfer.getData('text/x-core-chart');
            if (!edit || busy || !id) return;
            e.preventDefault(); e.stopPropagation(); setHoverSlot('');
            putChart(block,name,id,draggedControl(e.dataTransfer));
          }}>
          {edit && card && <button type="button" className="dd-slot-settings" aria-label={'Atur '+card.title} onClick={e=>{e.stopPropagation();setSelectedId(card.id);setSelectedFrame('');setSettingsOpen(true);}}>⋯</button>}
          {card ? renderCard(card,true) :
            <button type="button" disabled={!!busy} className="dd-slot-placeholder" onClick={e=>{e.stopPropagation(); chooseSlot(block,name);}}>＋ {name}</button>}
        </div>;
      }, view, activeSlots)}
    </div>;
    return template.expand && !template.slots.length
      ? <ExpandablePanel variant="html" title={template.expand}>{body}</ExpandablePanel>
      : body;
  };
  const chooseSource = (block:ContentBlock,name:string,value:string) => {
    if (value.startsWith('lib:')) putChart(block,name,value.slice(4));
    else bindSlot(block,name,value.slice(5));
  };
  const paletteCharts = [...catalog, ...pageCards.map(c=>c.chart).filter((chart,i,list)=>
    !catalog.some(c=>c.chart_id===chart.chart_id) && list.findIndex(c=>c.chart_id===chart.chart_id)===i)];
  const filtered = catalog.filter(c => c.name.toLowerCase().includes(search.toLowerCase()));
  const changeView = (name:string) => {
    if (grouped.has(selectedId)) setSelectedId('');
    setActiveView(name); setSlotTarget(null);
  };
  const back = onBack && <button type="button" className={preview ? 'lobby-home-button' : 'u-dataset-action'}
    disabled={saving} onClick={() => void backToCatalog()}>← Daftar dashboard</button>;
  const actions = <div className="dd-header-actions">
    {!preview && back}
    {edit && <button type="button" className="u-dataset-action" onClick={()=>{setSelectedId('');setDashboardSettingsTab('information');setSettingsOpen(true);}}>⚙ Dashboard Properties</button>}
    {!organization && !preview && (readOnly || (!edit && pagePresentation?.voice)) && <VoiceCommandToggle/>}
    <button type="button" className="u-dataset-action" aria-pressed={fullscreen} onClick={() => void toggleFullscreen()}>
      {fullscreen ? '⤡ Keluar layar penuh' : '⛶ Layar penuh'}
    </button>
    <button type="button" className="u-dataset-action" disabled={saving || !!busy}
      onClick={() => {chartCache.current.clear(); setGridRevision(value => value + 1);}}>↻ Muat ulang data</button>
    {!edit && views.length>1 && <button type="button" className="u-dataset-action" disabled={saving || !!busy}
      onClick={() => changeView(views[(views.indexOf(view)+1)%views.length])}>
      Lihat {views[(views.indexOf(view)+1)%views.length]}
    </button>}
    {preview && !companyPage && pages.length === 1 && selections.length > 0 &&
      <button type="button" className="u-dataset-action" onClick={() => setSelections([])}>Reset filter ({selections.length})</button>}
    {readOnly ? onRequestEdit && <button type="button" className="u-dataset-action" onClick={onRequestEdit}>✎ Edit di Data Studio</button>
      : <button type="button" className="u-dataset-action" disabled={saving || !!busy} onClick={() => {setEdit(!edit);}}>
        {edit ? '▶ Lihat dashboard' : '✎ Edit dashboard'}
      </button>}
    {onSave && <button type="button" className="u-dataset-action is-primary" disabled={saving || !!busy || imageLoading}
      onClick={() => void save()}>{saving ? 'Menyimpan…' : '▣ Simpan dashboard'}</button>}
  </div>;
  const menuCard=contextMenu && cards.find(c=>c.id===contextMenu.id);
  const menuBlock=contextMenu && blocks.find(b=>b.id===contextMenu.id);
  return <section ref={editorRef} className={`dd-shell${readOnly ? ' dd-shell-viewer' : ''}${header || (companyPage && !edit) ? ' dd-daily-preview' : ''}`} data-appearance={appearance} onKeyDown={event => { if (event.key === 'Escape' && document.fullscreenElement === editorRef.current && !filterTarget) { event.preventDefault(); event.stopPropagation(); void toggleFullscreen(); } }}>
    {edit && confirmPageRemoval && createPortal(<div className="dd-shell dd-filter-dialog-backdrop" onMouseDown={e=>{if(e.target===e.currentTarget)setConfirmPageRemoval(false);}} onKeyDown={e=>{if(e.key==='Escape'){e.stopPropagation();setConfirmPageRemoval(false);}}}>
      <div className="dd-filter-dialog dd-confirm-dialog" role="dialog" aria-modal="true" aria-labelledby="dd-confirm-title">
        <div className="dd-folder-heading"><strong>Konfirmasi</strong><button type="button" aria-label="Tutup konfirmasi" onClick={()=>setConfirmPageRemoval(false)}>×</button></div>
        <header><div><h2 id="dd-confirm-title">Hapus halaman?</h2><p>Halaman {pages.find(page=>page.id===activePage)?.name || 'ini'} dan seluruh komponennya akan dihapus dari dashboard.</p></div></header>
        <footer><button type="button" onClick={()=>setConfirmPageRemoval(false)}>Batal</button><button type="button" onClick={removePage}>Hapus halaman</button></footer>
      </div></div>, document.fullscreenElement ?? document.body)}
    {edit && contextMenu && (menuCard || menuBlock) && createPortal(<div className="dd-shell dd-context-menu" role="menu" aria-label={'Tindakan '+(menuCard?.title ?? 'komponen')}
      style={{left:Math.max(8,Math.min(contextMenu.x,window.innerWidth-252)),top:Math.max(8,Math.min(contextMenu.y,window.innerHeight-175))}}
      onPointerDown={e=>e.stopPropagation()} onContextMenu={e=>e.preventDefault()}>
      <small>{menuCard?.title ?? CONTENT_TYPES.find(c=>c.kind===menuBlock?.kind)?.label ?? 'Komponen'}</small>
      <button role="menuitem" type="button" onClick={()=>{setContextMenu(null);setSettingsOpen(true);}}>⚙ Pengaturan komponen</button>
      {menuCard && <button role="menuitem" type="button" onClick={()=>{setContextMenu(null);setFilterTarget(menuCard.id);}}>◇ Filter yang memengaruhi chart</button>}
      {menuBlock?.kind==='html' && <button role="menuitem" type="button" onClick={()=>{setContextMenu(null);setEditingHtml(menuBlock.id);}}>‹/› Edit HTML</button>}
    </div>,document.fullscreenElement ?? document.body)}
    {edit && filterTarget && (() => {
      const target=cards.find(c=>c.id===filterTarget);
      if (!target) return null;
      const sources=cards.filter(c=>c.id!==target.id && (isFilter(c) || c.mappings.some(m=>m.targetCardId===target.id)));
      return createPortal(<div className="dd-shell dd-filter-dialog-backdrop" onMouseDown={e=>{if(e.target===e.currentTarget) setFilterTarget('');}}>
        <div className="dd-filter-dialog" role="dialog" aria-modal="true" aria-labelledby="dd-filter-dialog-title" onKeyDown={e=>{if(e.key==='Escape'){e.stopPropagation();setFilterTarget('');}}}>
          <div className="dd-folder-heading"><strong>Interaksi dashboard</strong><button type="button" aria-label="Tutup pengaturan filter" onClick={()=>setFilterTarget('')}>×</button></div><header><div><small>HUBUNGAN FILTER</small><h2 id="dd-filter-dialog-title">Filter untuk {target.title}</h2><p>Pilih filter sumber yang memengaruhi chart ini. Pengaturan ini memakai hubungan yang sama dengan daftar chart tujuan pada filter. Simpan dashboard setelah selesai.</p></div></header>
          <div className="dd-filter-dialog-body">
            {sources.length===0 && <p>Belum ada komponen filter. Tambahkan Filter Dropdown atau Filter Tanggal dari Chart Library.</p>}
            {sources.map(source=>{
              const mapping=source.mappings.find(m=>m.targetCardId===target.id);
              const columns=target.columns.filter(c=>source.chart.config.chart_type!=='filter_date' || dateColumn(c.type));
              return <div className="dd-filter-dialog-row" key={source.id}>
                <div><strong>{source.title}</strong><small>{isFilter(source) ? source.chart.config.chart_type==='filter_date' ? 'Filter tanggal' : 'Filter pilihan' : 'Pilihan chart'} · {pages.find(p=>p.id===source.pageId)?.name}</small></div>
                <label>Kolom pada chart<select aria-label={'Kolom tujuan untuk '+source.title} value={mapping?.targetColumn ?? ''} onChange={e=>{const value=e.target.value;update(source.id,c=>({...c,mappings:value ? mapping ? c.mappings.map(m=>m.targetCardId===target.id?{...m,targetColumn:value}:m) : [...c.mappings,{targetCardId:target.id,targetColumn:value}] : c.mappings.filter(m=>m.targetCardId!==target.id)}));}}><option value="">Tidak terhubung</option>{columns.map(c=><option key={c.name} value={c.name}>{c.name}</option>)}</select></label>
                <span className={mapping?.targetColumn?'is-connected':'is-disconnected'}>{mapping?.targetColumn?'Terhubung':'Tidak terhubung'}</span>
              </div>;
            })}
          </div><footer><button type="button" onClick={()=>setFilterTarget('')}>Selesai</button></footer>
        </div>
      </div>, document.fullscreenElement ?? document.body);
    })()}
    {preview ? <>
      <div className="dd-daily-toolbar">
        <div className="dd-daily-controls lobby-legacy-toolbar">{back}{!organization && <VoiceCommandToggle/>}</div>
        <details className="dd-daily-actions"
          onBlur={event => { if (!event.currentTarget.contains(event.relatedTarget)) event.currentTarget.open = false; }}
          onKeyDown={event => {
            if (event.key === 'Escape' && event.currentTarget.open) {
              event.preventDefault();
              event.stopPropagation();
              event.currentTarget.open = false;
              event.currentTarget.querySelector('summary')?.focus();
            }
          }}
          onClick={event => {
            if ((event.target as HTMLElement).closest('button')) event.currentTarget.open = false;
          }}>
          <summary tabIndex={0} aria-label="Tindakan dashboard" title="Tindakan dashboard">•••</summary>
          {actions}
        </details>
      </div>
    </> : <UniverseCatalogHeader title={readOnly ? name : 'Dashboard Designer'}
      hint={readOnly ? 'Dashboard / Viewer' : 'Katalog dashboard / Editor'} actions={actions} />}
    {!readOnly && (!preview || dirty) && <div className="dd-notice" role="status">{savedMessage && !dirty ? savedMessage : dirty ? 'Perubahan belum disimpan.' : baseline !== null ? 'Dashboard tersimpan.' : 'Dashboard baru belum disimpan.'}</div>}
    {replaceNotice && <div className="dd-notice" role="status">{replaceNotice}</div>}
    {error && <div className="dd-error" role="alert">{error}<button type="button" onClick={() => setError('')}>×</button></div>}
    {edit && gridCollisions(layout).length > 0 && <div className="dd-error" role="alert">Ada komponen yang bertumpuk pada halaman ini. <button type="button" onClick={() => {const repaired=repairGridCollisions(layout); if (!repaired) {setError('Layout terlalu panjang untuk dirapikan secara otomatis.');return;} applyLayout(repaired); setGridRevision(value => value + 1); setError('');}}>Rapikan layout</button></div>}
    <nav className="dd-pages" hidden={pages.length === 1 && (!!preview || (readOnly && selections.length === 0))} aria-label="Halaman dashboard" inert={saving || undefined}><div className="dd-page-tabs" role="tablist" aria-label="Pilih halaman">{pages.map(page => <button type="button" role="tab" key={page.id} disabled={!!busy} aria-selected={page.id === activePage} onClick={() => { if (page.id !== activePage) transitionPage(() => switchPage(page.id), pages.findIndex(item => item.id === page.id) < pages.findIndex(item => item.id === activePage) ? 'back' : 'forward'); }}>{page.name.trim() || 'Tanpa nama'}</button>)}{edit && <button type="button" className="dd-page-add" disabled={!!busy || pages.length >= 12} onClick={addPage}>＋ Halaman</button>}</div>{edit && <div className="dd-page-settings"><label>Nama halaman<input aria-label="Nama halaman" maxLength={60} value={pages.find(page => page.id === activePage)?.name || ''} onChange={e => setPages(old => old.map(page => page.id === activePage ? {...page,name:e.target.value} : page))}/></label><button type="button" disabled={!!busy || pages.length <= 1} onClick={()=>setConfirmPageRemoval(true)}>Hapus halaman</button></div>}{selections.length > 0 && <button type="button" className="dd-reset-filters" onClick={() => setSelections([])}>Reset filter ({selections.length})</button>}</nav>
    {htmlBlock && <TemplateEditor key={htmlBlock.id} html={htmlBlock.text} bound={Object.keys(htmlBlock.slots ?? {})}
      onCancel={()=>setEditingHtml('')} onApply={(text,names)=>{
        const slots=Object.fromEntries(Object.entries(htmlBlock.slots ?? {}).filter(([key])=>names.includes(key)));
        bindSlots(htmlBlock, slots, text); setEditingHtml('');
      }}/>}
    {companyPage && !edit ? <CompanyPresentation key={activePage} name={pages.find(p=>p.id===activePage)?.name||name} cards={pageCards} initialSite={reportSite(selections)} revision={gridRevision}
      page={pagePresentation??{...reconcilePage(activePage,pageCards),voice:false,layout:false}}/> :
    <DashboardPresentation name={name} config={edit?undefined:pagePresentation} cards={pageCards} selections={selections}
      load={async(id,signal)=>{
        const card=pageCards.find(c=>c.id===id)!;
        if(card.report==='healthcare')return {values:company?.sites.map(s=>s.healthcareID)??[],truncated:false};
        const spec=dashboardQuery(card.chart.config,id,card.columns.map(c=>c.name),interactions,selections,[],[]);
        const result=await queryCard(card,chartQuerySpec(spec),signal,nativeDraft,viewerDashboardId);
        if(result.is_sample)throw Error('CHART_SAMPLE_AGGREGATION_REJECTED');
        return {values:[...new Set(result.rows.map(r=>r.dimension).filter(v=>v && v!=='(NULL)' && v.length<=256))],truncated:result.truncated};
      }}
      renderChart={(id,values,height)=>{
        const card=pageCards.find(c=>c.id===id)!;
        if(card.report)return <ReportCard report={card.report} id={id} site={reportSite(values,card)} revision={gridRevision}/>;
        return <PresentedChart key={JSON.stringify(values)} card={card} height={height} interactions={interactions}
          selections={values} steps={steps[id]??noSteps} revision={gridRevision} nativeDraft={nativeDraft} viewerDashboardId={viewerDashboardId}/>;
      }}>
    <div ref={layoutRef} className={`dd-layout${!edit ? ' dd-view' : focusCanvas ? ' dd-focus' : ''}`} inert={saving || undefined}>
      {edit && <aside className="dd-sidebar dd-palette" onDragEnd={() => {setReplaceTarget(''); setHoverSlot(''); setNativeGap(null); setDropY(null);}}>
        <div className="dd-palette-tabs" role="tablist" aria-label="Komponen dashboard"><button type="button" role="tab" aria-selected={palette === 'layout'} onClick={() => setPalette('layout')}>Layout</button><button type="button" role="tab" aria-selected={palette === 'content'} onClick={() => setPalette('content')}>Konten</button><button type="button" role="tab" aria-selected={palette === 'chart'} onClick={() => setPalette('chart')}>Chart Library</button></div>
        {palette === 'layout' ? <><div className="dd-palette-heading"><h2>Susun layout</h2><span>12 kolom</span></div><p className="dd-note">Tarik layout ke kanvas atau klik untuk menambahkan di bagian bawah.</p>
          <div className="dd-presets">{FRAME_PRESETS.map(preset => <button type="button" className="dd-preset" draggable={!busy && cards.length + frames.length + blocks.length + preset.widths.length <= 40} onDragStart={e => {e.dataTransfer.setData('text/x-core-layout', preset.id); e.dataTransfer.effectAllowed='copy';}} onDragEnd={() => {setDropY(null);setNativeGap(null);}} disabled={!!busy || cards.length + frames.length + blocks.length + preset.widths.length > 40} key={preset.id} onClick={() => {setFrames(old => [...old, ...makeFrames(preset.widths, [...gridCards, ...old.filter(frame => frame.pageId === activePage), ...pageBlocks], frameHeight, () => crypto.randomUUID()).map(frame => ({ ...frame, pageId: activePage }))]); setSelectedId('');}}><span className="dd-preset-preview" aria-hidden="true">{preset.widths.map((width,i) => <i key={i} style={{flex:width}}/>)}</span><span>{preset.label}</span></button>)}</div>
          <label className="dd-frame-height">Tinggi slot<select value={frameHeight} onChange={e => setFrameHeight(Number(e.target.value))}><option value={3}>Ringkas · filter</option><option value={5}>Sedang</option><option value={7}>Tinggi · chart</option></select></label>
          <button className="dd-open-charts" type="button" onClick={() => setPalette('chart')}>Lanjut ke Chart Library →</button></> : palette === 'content' ? <><div className="dd-palette-heading"><h2>Konten</h2></div><p className="dd-note">Tarik ke tepi untuk menyisipkan atau ke tengah untuk mengganti. Klik ＋ untuk menambahkan.</p>{selectedFrame && <p className="dd-slot-hint">Slot dipilih — pilih komponen untuk mengisinya.</p>}<div className="dd-content-list">{CONTENT_TYPES.map(item => <div className="dd-catalog-item" key={item.kind} draggable={!busy} onDragStart={e => {e.dataTransfer.setData('text/x-core-content', item.kind); e.dataTransfer.effectAllowed='copy';}}><span><strong><span aria-hidden="true">{item.icon}</span> {item.label}</strong></span><button type="button" disabled={!!busy} aria-label={`Tambahkan ${item.label}`} onClick={() => addContent(item.kind)}>＋</button></div>)}</div></> : <><div className="dd-palette-heading"><h2>Chart Library</h2><span>{catalog.length} chart</span></div>{!organization && <FilterPalette charts={paletteCharts} busy={!!busy} onAdd={addFromLibrary}/>}
          {currentSlot && <button type="button" className="dd-slot-hint" onClick={()=>setSlotTarget(null)}>Tujuan · {currentSlot.name} ×</button>}
          <input aria-label="Cari chart" placeholder="Cari chart…" value={search} onChange={e => setSearch(e.target.value)}/>{selectedFrame && <p className="dd-slot-hint">Slot dipilih — pilih chart untuk mengisinya.</p>}<div className="dd-catalog">{filtered.map(chart => <div className="dd-catalog-item" key={chart.chart_id} draggable onDragStart={e => e.dataTransfer.setData('text/x-core-chart', chart.chart_id)}><span><strong>{chart.name}</strong><small>{chart.config?.chart_type?.replaceAll('_',' ') || 'Chart'}</small></span><button type="button" disabled={!!busy} aria-label={`Tambahkan ${chart.name}`} onClick={() => addFromLibrary(chart.chart_id)}>＋</button></div>)}{!filtered.length && <p className="dd-note">{organization&&!catalog.length?'Belum ada grafik yang dapat diakses. Buat grafik di Chart Library atau periksa izin grup.':'Tidak ada chart ditemukan.'}</p>}</div></>}
      </aside>}
      <main className="dd-main"><div ref={pageContentRef} className="studio-tab-content">
        <div className="dd-canvas-title" hidden={readOnly || !!preview}>
          <input aria-label="Nama dashboard" value={name} maxLength={organization?80:150} onChange={e => {setName(e.target.value); onNameChange?.(e.target.value);}} disabled={!edit}/><span>{pageCards.length} chart{edit && pageFrames.length ? ` · ${pageFrames.length} slot kosong` : ''}</span>
          {edit && <div className="dd-canvas-tools">
            {views.length>1 && <select aria-label="Tampilan template" disabled={!!busy} value={view}
              onChange={event => changeView(event.target.value)}>
              {views.map(name=><option key={name}>{name}</option>)}
            </select>}
            <span className="dd-canvas-scale" title="Skala terhadap tampilan dashboard">{Math.round(scale * 100)}%</span>
            <button type="button" aria-pressed={focusCanvas} onClick={() => setFocusCanvas(!focusCanvas)}
              title={focusCanvas ? 'Tampilkan kembali komponen dan pengaturan' : 'Sembunyikan kedua panel untuk mengedit pada ukuran 100%'}>
              {focusCanvas ? <Minimize2 size={14}/> : <Maximize2 size={14}/>}
              {focusCanvas ? 'Tampilkan panel' : 'Fokus kanvas'}
            </button>
          </div>}
        </div>
        <div ref={viewportRef} className="dd-viewport" style={viewportStyle}>
          <div ref={sceneRef} className="dd-scene" style={sceneStyle}>
            <div className="dd-canvas" aria-busy={!!busy} style={{background:backgroundMode==='theme' ? 'var(--core-bg)' : bg,color:textColor}} onDragOver={e => {
        if (!edit) return;
        if (e.dataTransfer.types.includes('text/x-core-layout') || e.dataTransfer.types.includes('text/x-core-content') || e.dataTransfer.types.includes('text/x-core-chart')) {
          e.preventDefault(); e.dataTransfer.dropEffect='copy';
          const point = canvasPoint(e.currentTarget,e.clientX,e.clientY);
          if (isFreeGap(layout, point.x, point.y)) {
            const preview = findFreePlacement(layout,{i:'preview',x:0,y:0,w:12,h:frameHeight},point.x,point.y);
            setNativeGap(old => old && preview && old.x === preview.x && old.y === preview.y && old.w === preview.w && old.h === preview.h ? old : preview); setDropY(null);
          } else { setNativeGap(null); setDropY(insertFrameRow([12], occupied, frameHeight, point.y, () => '').y); }
        }
      }} onDragLeave={e => {if (!(e.relatedTarget instanceof Node) || !e.currentTarget.contains(e.relatedTarget)) {setDropY(null);setNativeGap(null);}}} onDrop={e => {
        if (!edit) return;
        const preset=e.dataTransfer.getData('text/x-core-layout'); const content=e.dataTransfer.getData('text/x-core-content'); const id=e.dataTransfer.getData('text/x-core-chart');
        const point=canvasPoint(e.currentTarget,e.clientX,e.clientY);
        if (content && CONTENT_TYPES.some(item => item.kind === content)) {e.preventDefault(); addContent(content as PaletteKind, '', point);}
        else if (preset) {e.preventDefault(); insertPreset(preset,point.y,point.x);}
        else if (id) {e.preventDefault(); void add(id, '', undefined, point,draggedControl(e.dataTransfer));}
        setDropY(null); setNativeGap(null);
      }}>
      {busy && !addingFrame && <div className="dd-add-overlay dd-add-overlay-canvas" role="status"><span className="dd-loading-spinner" aria-hidden="true"/><span>Menambahkan chart…</span></div>}
      {edit && (nativeGap || freePreview) && <div className="dd-gap-preview" aria-hidden="true" style={{left:`calc(${(nativeGap || freePreview)!.x / 12 * 100}% + ${12 - (nativeGap || freePreview)!.x}px)`,width:`calc(${(nativeGap || freePreview)!.w / 12 * 100}% - ${(nativeGap || freePreview)!.w + 12}px)`,top:12+(nativeGap || freePreview)!.y*rowPitch,height:(nativeGap || freePreview)!.h*rowPitch-12}}/>}
      {edit && dropY !== null && <div className="dd-drop-line" style={{top:dropY * rowPitch + 5}} aria-hidden="true"><span>Lepas di sini</span></div>}
      {!gridCards.length && !pageBlocks.length && (!edit || !pageFrames.length) ? <div className="dd-empty"><strong>Mulai susun dashboard</strong><p>{edit ? 'Pilih layout di sebelah kiri, lalu isi slot dengan chart.' : 'Belum ada chart di dashboard.'}</p></div> : <Grid key={`${activePage}:${gridRevision}`} className="dd-grid"
        layout={layout} gridConfig={{cols:12, rowHeight, margin:[12,12]}} compactor={getCompactor(null, false, moving)}
        positionStrategy={{...transformStrategy, scale}}
        dragConfig={{enabled:edit && !busy, handle:'.dd-move-handle', cancel:'button, input, select, textarea, .react-resizable-handle'}}
        resizeConfig={{enabled:edit && !busy, handles:['se','e','s']}}
        onDragStart={() => {dragBeforeRef.current = layout.map(item => ({...item})); setMoving(true);}}
        onDrag={(_items, _old, current, _placeholder, event) => {
          const before = dragBeforeRef.current;
          const next = current ? dragIntent(current.i, event, before) : null;
          const source = current && before.find(item => item.i === current.i);
          const gap = source && next?.position === 'free'
            ? findFreePlacement(before.filter(item => item.i !== source.i), source, next.x ?? -1, next.y ?? -1)
            : null;
          setFreePreview(gap);
          // GridLayout also needs to repaint for motion within the same cell.
          setDragPreview(next ?? { targetId: null, position: 'end' });
        }}
        onDragStop={(_items, _old, current, _placeholder, event) => {
          setMoving(false); setDragPreview(null); setFreePreview(null);
          if (current) finishDrag(current.i, event);
          else if (dragBeforeRef.current.length) {applyLayout(dragBeforeRef.current); dragBeforeRef.current = [];}
          setGridRevision(value => value + 1);
        }}
        onResizeStart={() => {resizeBeforeRef.current = layout.map(item => ({...item}));}}
        onResizeStop={(items, _old, current) => {
          applyLayout(current ? reflowResizedGrid(resizeBeforeRef.current, items, current.i) : items);
          resizeBeforeRef.current = [];
          setGridRevision(value => value + 1);
        }}>
        {edit && pageFrames.map((frame,index) => <div key={frame.id} className={`dd-frame${selectedFrame === frame.id ? ' is-selected' : ''}${dragPreview?.targetId === frame.id ? ` dd-drop-${dragPreview.position}` : ''}`} onClick={() => {setSelectedFrame(frame.id); setSelectedId(''); setPalette('chart');}} onDragOver={e => {if ((e.dataTransfer.types.includes('text/x-core-chart') || e.dataTransfer.types.includes('text/x-core-content'))) {e.preventDefault(); e.stopPropagation();}}} onDrop={e => {const content=e.dataTransfer.getData('text/x-core-content'); const id=e.dataTransfer.getData('text/x-core-chart'); if (content && CONTENT_TYPES.some(item => item.kind === content)) {e.preventDefault(); e.stopPropagation(); addContent(content as PaletteKind, frame.id);} else if (id) {e.preventDefault(); e.stopPropagation(); void add(id, frame.id,undefined,undefined,draggedControl(e.dataTransfer));}}}>
          {busy && addingFrame === frame.id && <div className="dd-add-overlay" role="status"><span className="dd-loading-spinner" aria-hidden="true"/><span>Menambahkan chart…</span></div>}
          <div className="dd-frame-head dd-move-handle" title="Tarik bagian ini untuk memindahkan slot"><span className="dd-handle" aria-hidden="true">⠿</span><span>Slot {index + 1}</span><button type="button" disabled={!!busy} aria-label={`Hapus slot ${index + 1}`} onClick={e => {e.stopPropagation(); reflowAfterRemoval(frame.id); setFrames(old => old.filter(item => item.id !== frame.id)); if (selectedFrame === frame.id) setSelectedFrame('');}}>×</button></div><button className="dd-frame-target" type="button" disabled={!!busy} onClick={e => {e.stopPropagation(); setSelectedFrame(frame.id); setSelectedId(''); setPalette('chart');}}><span>＋</span><strong>Tambahkan chart atau konten</strong><small>Tarik ke sini atau klik untuk memilih</small></button>
        </div>)}

        {pageBlocks.map(block => <div key={block.id} {...replacement(block.id)}
          onContextMenu={e=>{if(edit){e.preventDefault();e.stopPropagation();setSelectedId(block.id);setSelectedFrame('');setContextMenu({id:block.id,x:e.clientX,y:e.clientY});}}} onDoubleClick={e=>{if(edit){e.preventDefault();e.stopPropagation();setSelectedId(block.id);setSelectedFrame('');setContextMenu(null);setSettingsOpen(true);}}} className={`dd-content-block${replaceTarget === block.id ? ' dd-replace-target' : ''}${edit && block.sources ? ' dd-move-handle' : ''} dd-content-${block.kind}${selectedId === block.id && edit ? ' is-selected' : ''}${edit ? ' is-editing' : ''}${dragPreview?.targetId === block.id ? ` dd-drop-${dragPreview.position}` : ''}`} onClick={() => {if (edit) {setSelectedId(block.id); setSelectedFrame('');}}}>
          {edit && <div className="dd-content-head dd-move-handle" title="Tarik bagian ini untuk memindahkan komponen"><span className="dd-handle" aria-hidden="true">⠿</span><span>{CONTENT_TYPES.find(item => item.kind === block.kind)?.label}</span>
            {block.kind==='html' && <button type="button" disabled={!!busy} onClick={e=>{e.stopPropagation();setEditingHtml(block.id);}}>Edit HTML</button>}
            <button type="button" aria-label="Atur komponen" disabled={!!busy} onClick={e => {e.stopPropagation();setSelectedId(block.id);setSelectedFrame('');setSettingsOpen(true);}}>Atur</button><button type="button" disabled={!!busy} aria-label="Hapus komponen" onClick={e => {e.stopPropagation();removeBlock(block);}}>×</button></div>}
          {block.sources && renderComponent(block)}
          {addingFrame === block.id && busy && <div className="dd-add-overlay" role="status">Mengganti komponen…</div>}
          {block.kind === 'text' && <div className="dd-content-text" style={{color:block.color,fontSize:block.fontSize,textAlign:block.align}}>{block.text}</div>}
          {block.kind === 'image' && (block.image ? <img className="dd-content-image" src={block.image} alt={block.alt}/> : edit ? <div className="dd-content-placeholder">Pilih gambar pada panel pengaturan</div> : null)}
          {block.kind === 'divider' && <div className="dd-content-divider" style={{borderColor:block.color}}/>}
          {block.kind === 'spacer' && edit && <div className="dd-content-placeholder">Ruang kosong</div>}
        </div>)}
        {gridCards.map(card => <div key={card.id} {...replacement(card.id)} className={`dd-card${hasPanelHeader(card.chart.config) ? " dd-panel-card" : ""}${replaceTarget === card.id ? ' dd-replace-target' : ''}${selectedId === card.id && edit ? ' is-selected' : ''}${dragPreview?.targetId === card.id ? ` dd-drop-${dragPreview.position}` : ''}`} style={{background:card.backgroundMode==='theme'?'var(--core-panel)':card.background,...(card.backgroundMode ? {'--dd-card-background':card.backgroundMode==='theme'?'var(--core-panel)':card.background} as React.CSSProperties : {}),color:textColor}} onContextMenu={e=>{if(edit){e.preventDefault();e.stopPropagation();setSelectedId(card.id);setSelectedFrame('');setContextMenu({id:card.id,x:e.clientX,y:e.clientY});}}} onDoubleClick={e=>{if(edit){e.preventDefault();e.stopPropagation();setSelectedId(card.id);setSelectedFrame('');setContextMenu(null);setSettingsOpen(true);}}} onClick={() => {if (edit) {setSelectedId(card.id); setSelectedFrame('');}}}>{busy && addingFrame === card.id && <div className="dd-add-overlay" role="status"><span className="dd-loading-spinner" aria-hidden="true"/><span>Mengganti chart…</span></div>}<div className={`dd-card-head${edit ? ' dd-move-handle' : ''}`} title={edit ? 'Tarik bagian ini untuk memindahkan chart' : undefined}><span aria-hidden="true">◇</span><strong>{card.title}</strong>{edit && <button type="button" className="dd-item-settings" aria-label={'Atur '+card.title} onClick={e=>{e.stopPropagation();setSelectedId(card.id);setSelectedFrame('');setSettingsOpen(true);}}>⋯</button>}{edit && <button type="button" disabled={!!busy} onClick={e => {e.stopPropagation(); remove(card.id);}} aria-label={`Hapus ${card.title}`}>×</button>}</div>{renderCard(card)}</div>)}
      </Grid>}
            </div>
          </div>
        </div>
      </div></main>
      {edit && settingsOpen && createPortal(<div className="dd-shell dd-settings-backdrop" onMouseDown={e=>{if(e.target===e.currentTarget)setSettingsOpen(false);}} onKeyDown={e=>{if(e.key==='Escape'){e.stopPropagation();setSettingsOpen(false);}}}><aside role="dialog" aria-modal="true" aria-label={selectedBlock || selected ? 'Pengaturan komponen' : 'Dashboard Properties'} className={`dd-sidebar dd-inspector dd-settings-dialog${selectedBlock || selected ? '' : ' dd-dashboard-properties'}`}><div className="dd-settings-title"><h2>{selectedBlock || selected ? 'Pengaturan komponen' : 'Dashboard Properties'}</h2><button type="button" aria-label="Tutup pengaturan" onClick={()=>setSettingsOpen(false)}>×</button></div><div className="dd-settings-content">{selectedBlock ? <><h3>{CONTENT_TYPES.find(item => item.kind === selectedBlock.kind)?.label}</h3>
        {selectedBlock.kind==='html' && <TemplateSettings block={selectedBlock} busy={!!busy}
          pageCards={pageCards} gridCards={gridCards} catalog={catalog} names={templates.get(selectedBlock.id)?.slots ?? []}
          onChoose={(name,value)=>chooseSource(selectedBlock,name,value)} onLibrary={()=>{setSettingsOpen(false);setPalette('chart');}}
          onEdit={()=>{setSettingsOpen(false);setEditingHtml(selectedBlock.id);}} onChart={setSelectedId} onTarget={name=>{setSettingsOpen(false);chooseSlot(selectedBlock,name);}}
          onRelease={()=>bindSlots(selectedBlock,{})}/>}
        {replaceMenu(selectedBlock.id, selectedBlock.kind)}
        {selectedBlock.kind === 'text' && <><label>Teks<textarea maxLength={4000} value={selectedBlock.text} onChange={e => updateBlock(selectedBlock.id,{text:e.target.value})}/></label><label>Ukuran teks<input type="number" min={10} max={96} value={selectedBlock.fontSize} onChange={e => updateBlock(selectedBlock.id,{fontSize:Math.max(10,Math.min(96,Number(e.target.value)||10))})}/></label><label>Perataan<select value={selectedBlock.align} onChange={e => updateBlock(selectedBlock.id,{align:e.target.value as ContentBlock['align']})}><option value="left">Kiri</option><option value="center">Tengah</option><option value="right">Kanan</option></select></label></>}{(selectedBlock.kind === 'text' || selectedBlock.kind === 'divider') && <label>Warna<input type="color" value={selectedBlock.color} onChange={e => updateBlock(selectedBlock.id,{color:e.target.value})}/></label>}{selectedBlock.kind === 'image' && <><label>Pilih gambar<input type="file" disabled={imageLoading} accept="image/png,image/jpeg,image/webp,image/gif" onChange={e => {uploadImage(selectedBlock.id,e.target.files?.[0]);e.target.value='';}}/></label><small className="dd-note">PNG, JPG, WebP, atau GIF · maksimal 2 MB.</small><label>Teks alternatif<input maxLength={150} value={selectedBlock.alt} onChange={e => updateBlock(selectedBlock.id,{alt:e.target.value})}/></label>{selectedBlock.image && <button type="button" onClick={() => updateBlock(selectedBlock.id,{image:''})}>Hapus gambar</button>}</>}{selectedBlock.kind === 'spacer' && <p className="dd-note">Geser sudut untuk mengubah ukuran ruang kosong.</p>}<button className="dd-clear-selection" type="button" onClick={() => setSettingsOpen(false)}>Selesai</button></> : selected ? <>
        <h3>{selected.title} {isFilter(selected) && <small>· Filter</small>}</h3>
        {grouped.has(selected.id)
          ? <button type="button" onClick={() => setSelectedId(pageBlocks.find(b => b.sources?.includes(selected.id))!.id)}>← Kembali ke komponen</button>
          : replaceMenu(selected.id)}
        {isFilter(selected) && <label>Tampilan filter<select value={selected.control ?? ''} onChange={e=>{
          const control=validControl(selected.chart,e.target.value);
          update(selected.id,c=>({...c,control}));
          if (selected.chart.config.chart_type==='filter_date') setSelection(selected.id, control || selected.chart.config.properties?.dateMode==='month'
            ? periodSelection(selected.id,currentMonth(),control==='year') : null);
        }}>
          <option value="">Sesuai Chart Library</option>
          {selected.chart.config.chart_type==='filter_date' ? <><option value="month">Bulan</option><option value="year">Tahun</option></>
            : <option value="healthcare">Healthcare</option>}
        </select></label>}
        <button type="button" className="dd-filter-open" onClick={()=>{setSettingsOpen(false);setFilterTarget(selected.id);}}>⚙ Filter yang memengaruhi chart ini</button><label>Judul chart<input maxLength={150} value={selected.title} onChange={e => update(selected.id,c => ({...c,title:e.target.value}))}/></label><label>Warna kartu<select value={selected.backgroundMode ?? (hasPanelHeader(selected.chart.config) ? 'theme' : 'custom')} onChange={e=>update(selected.id,c=>({...c,backgroundMode:e.target.value as 'theme'|'custom'}))}><option value="theme">Ikuti theme</option><option value="custom">Warna khusus</option></select></label>{(selected.backgroundMode ?? (hasPanelHeader(selected.chart.config) ? 'theme' : 'custom'))==='custom' && <label>Pilih warna kartu<input type="color" value={selected.background} onChange={e=>update(selected.id,c=>({...c,background:e.target.value,backgroundMode:'custom'}))}/></label>}{!selected.chart.config.panel && (!selected.report || selected.report==='healthcare') && <><div className="dd-divider"/><h3>Chart yang dipengaruhi pilihan ini</h3><p className="dd-note">Setiap baris adalah chart tujuan dan kolom yang menerima pilihan dari komponen ini.</p>{selected.mappings.map((m,i) => <div className="dd-mapping" key={i}><select aria-label="Chart tujuan" value={m.targetCardId} onChange={e => update(selected.id,c => ({...c,mappings:c.mappings.map((x,n) => n === i ? {targetCardId:e.target.value,targetColumn:''} : x)}))}><option value="">Pilih chart</option>{cards.filter(c => c.id !== selected.id).map(c => <option value={c.id} key={c.id}>{c.title} · {pages.find(page => page.id === c.pageId)?.name}</option>)}</select><select aria-label="Kolom tujuan" value={m.targetColumn} onChange={e => update(selected.id,c => ({...c,mappings:c.mappings.map((x,n) => n === i ? {...x,targetColumn:e.target.value} : x)}))}><option value="">Pilih kolom</option>{cards.find(c => c.id === m.targetCardId)?.columns.filter(c => selected.chart.config.chart_type !== 'filter_date' || dateColumn(c.type)).map(c => <option value={c.name} key={c.name}>{c.name}</option>)}</select><button type="button" onClick={() => update(selected.id,c => ({...c,mappings:c.mappings.filter((_,n) => n !== i)}))}>Hapus</button></div>)}<button type="button" disabled={cards.length < 2} onClick={() => update(selected.id,c => ({...c,mappings:[...c.mappings,{targetCardId:'',targetColumn:''}]}))}>＋ Tambah pemetaan</button></>}
        {!isFilter(selected) && !selected.chart.config.panel && selected.chart.config.chart_type !== 'kpi' && <><div className="dd-divider"/><h3>Drill-down</h3><p className="dd-note">Urutan kolom menentukan tingkat detail.</p>{selected.drillPath.map((column,i) => <div className="dd-mapping" key={i}><select aria-label={`Tingkat drill ${i+1}`} value={column} onChange={e => {update(selected.id,c => ({...c,drillPath:c.drillPath.map((x,n) => n === i ? e.target.value : x)})); setSteps(old => ({...old,[selected.id]:[]}));}}><option value="">Pilih kolom</option>{selected.columns.filter(c => c.name === column || !selected.drillPath.includes(c.name)).map(c => <option key={c.name} value={c.name}>{c.name}</option>)}</select><button type="button" onClick={() => {update(selected.id,c => ({...c,drillPath:c.drillPath.filter((_,n) => n !== i)}));setSteps(old => ({...old,[selected.id]:[]}));}}>Hapus</button></div>)}<button type="button" disabled={selected.drillPath.length >= 8} onClick={() => update(selected.id,c => ({...c,drillPath:[...c.drillPath, c.drillPath.length ? '' : c.chart.config.dimension]}))}>＋ Tingkat drill</button></>}
        <button className="dd-clear-selection" type="button" onClick={() => setSettingsOpen(false)}>Selesai</button></> : <><div className="dd-property-tabs" role="tablist" aria-label="Pengaturan dashboard"><button type="button" role="tab" aria-selected={dashboardSettingsTab==='information'} onClick={()=>setDashboardSettingsTab('information')}>Information</button><button type="button" role="tab" aria-selected={dashboardSettingsTab==='general'} onClick={()=>setDashboardSettingsTab('general')}>General</button><button type="button" role="tab" aria-selected={dashboardSettingsTab==='filters'} onClick={()=>setDashboardSettingsTab('filters')}>Nilai awal</button>
          <button type="button" role="tab" aria-selected={dashboardSettingsTab==='presentation'} onClick={()=>setDashboardSettingsTab('presentation')}>Voice &amp; Presentation</button>
        </div>{dashboardSettingsTab==='presentation' ? <PresentationSettings pages={pages} cards={cards} initialPage={activePage} configs={presentation} update={setPresentationDraft}/> : dashboardSettingsTab==='information' ? <div className="dd-information">
          <div className="dd-information-title"><span aria-hidden="true">▥</span><div><small>DASHBOARD</small><strong>{name || 'Dashboard baru'}</strong></div></div>
          <div className="dd-information-owner"><strong>Pemilik &amp; akses</strong>{organization ? <small>Draf untuk pembuat dan admin. Setelah terbit, anggota dengan akses Dashboard Library dapat melihat hasilnya.</small> : dashboardId ? nativeDraft ? <NativeObjectSharing kind="DASHBOARD" id={dashboardId} compact/> : <OwnershipGrid objectType="DASHBOARD" objectId={dashboardId}/> : <small>Simpan dashboard untuk mengatur akses.</small>}</div>
          <div className="dd-information-stats"><div><strong>{pages.length}</strong><small>Halaman</small></div><div><strong>{cards.length}</strong><small>Komponen chart</small></div><div><strong>{new Set(cards.map(card=>card.chart.config.dataset_id).filter(Boolean)).size}</strong><small>Dataset</small></div></div>
          <h3>Dataset yang digunakan</h3><p className="dd-note">Dataset dari seluruh chart dan filter pada dashboard ini.</p>
          <label><span className="ca-chart-sr-only">Cari dataset dashboard</span><input aria-label="Cari dataset dashboard" placeholder="Cari dataset…" value={informationSearch} onChange={e=>setInformationSearch(e.target.value)}/></label>
          {informationStatus==='loading' && <p role="status" className="dd-note">Memuat informasi dataset…</p>}
          {informationStatus==='error' && <p role="status" className="dd-note">Informasi dataset belum dapat dimuat. ID dataset tetap ditampilkan.</p>}
          {Array.from(new Set(cards.map(card=>card.chart.config.dataset_id).filter(Boolean))).map(id=>{
            const dataset=informationDatasets.find(item=>item.dataset_id.toLowerCase()===id.toLowerCase());
            const linked=cards.filter(card=>card.chart.config.dataset_id===id);
            const displayName=dataset?.dataset_name || id;
            if (!`${displayName} ${dataset?.connection_name || ''}`.toLowerCase().includes(informationSearch.trim().toLowerCase())) return null;
            return <div key={id} className="dd-information-dataset"><span aria-hidden="true">▤</span><div><strong>{displayName}</strong><small>{id===companySource?'Laporan langsung · HealthcareID':dataset?.connection_name || (informationStatus==='loading' ? 'Memuat sumber…' : 'Sumber tidak tersedia')} · {linked.length} komponen</small></div></div>;
          })}
          {!cards.some(card=>card.chart.config.dataset_id) && <p className="dd-note">Belum ada dataset yang digunakan.</p>}
        </div> : dashboardSettingsTab==='general' ? <><label>Gaya dashboard<select value={appearance} onChange={e => setAppearance(e.target.value as 'standard' | 'cosmic')}><option value="standard">Standar</option><option value="cosmic">Cosmic dashboard</option></select></label><label>Warna latar<select value={backgroundMode} onChange={e=>setBackgroundMode(e.target.value as 'theme'|'custom')}><option value="theme">Ikuti theme</option><option value="custom">Warna khusus</option></select></label>{backgroundMode==='custom' ? <label>Pilih warna<input type="color" value={bg} onChange={e => setBg(e.target.value)}/></label> : <p className="dd-note">Latar mengikuti theme aktif saat dashboard dibuka.</p>}<label>Warna teks<input type="color" value={textColor} onChange={e => setTextColor(e.target.value)}/></label></> : <><h3>Nilai awal komponen</h3><p className="dd-note">Nilai digunakan saat dashboard dibuka. Combo dan tanggal yang memakai dataset dan field yang sama akan terisi otomatis. Chart mengikuti hubungan filter komponen yang sudah diatur.</p>
        {globalFilters.length === 0 && <p className="dd-note">Belum ada nilai awal.</p>}
        {globalFilters.map(item=>{
          const dataset=informationDatasets.find(row=>row.dataset_id===item.dataset_id);
          const targets=cards.filter(card=>matchesDefault(card,item));
          return <div className="dd-default-list-row" key={item.id}><div><strong>{item.column || 'Nilai awal baru'}</strong><small>{dataset?.dataset_name || item.dataset_id || 'Pilih dataset'} · {targets.length} komponen</small><small>{item.mode==='current_month'?'Bulan berjalan':item.mode==='current_year'?'Tahun berjalan':item.value || 'Belum dipilih'}</small></div><button type="button" onClick={()=>setEditingDefaultId(editingDefaultId===item.id?'':item.id)}>Atur</button><button type="button" onClick={()=>{setGlobalFilters(old=>old.filter(f=>f.id!==item.id));setEditingDefaultId('');}}>Hapus</button></div>;
        })}
        <button type="button" disabled={globalFilters.length>=8 || !cards.some(isFilter)} onClick={()=>{const id=crypto.randomUUID();setGlobalFilters(old=>[...old,{id,dataset_id:'',column:'',mode:'value',value:''}]);setEditingDefaultId(id);}}>＋ Tambah nilai awal</button>
        {globalFilters.filter(item=>item.id===editingDefaultId).map(item=>{
          const controls=cards.filter(isFilter);
          const datasets=Array.from(new Set(controls.map(card=>card.chart.config.dataset_id).filter(Boolean)));
          const fields=Array.from(new Map(controls.filter(card=>card.chart.config.dataset_id===item.dataset_id).map(card=>[card.chart.config.dimension,card])).values());
          const target=fields.find(card=>card.chart.config.dimension===item.column);
          const patch=(change:Partial<GlobalFilter>)=>setGlobalFilters(old=>old.map(row=>row.id===item.id?{...row,...change}:row));
          return <div className="dd-dashboard-filter" key={item.id}><strong>Atur nilai awal</strong>
            <label>Dataset<select aria-label="Dataset nilai awal" value={item.dataset_id} onChange={e=>patch({dataset_id:e.target.value,column:'',value:'',mode:'value'})}><option value="">Pilih dataset</option>{datasets.map(id=><option key={id} value={id}>{informationDatasets.find(row=>row.dataset_id===id)?.dataset_name || id}</option>)}</select></label>
            <label>Field komponen<select aria-label="Field nilai awal" value={item.column} onChange={e=>{const card=fields.find(row=>row.chart.config.dimension===e.target.value);patch({column:e.target.value,value:'',mode:card?.chart.config.chart_type==='filter_date'?'current_month':'value'});}}><option value="">Pilih field</option>{fields.map(card=><option key={card.chart.config.dimension} value={card.chart.config.dimension}>{card.chart.config.dimension}</option>)}</select></label>
            {target?.report==='healthcare'?<label>Healthcare<select value={item.value} onChange={e=>patch({value:e.target.value})}>
              <option value="">Semua fasilitas</option>{company?.sites.map(site=><option key={site.healthcareID} value={site.healthcareID}>{site.healthcareName}</option>)}
            </select></label>:target?.chart.config.chart_type==='filter_date' ? <><label>Periode<select aria-label="Periode nilai awal" value={item.mode} onChange={e=>patch({mode:e.target.value as GlobalFilter['mode'],value:''})}><option value="current_month">Bulan berjalan</option><option value="month">Bulan tertentu</option><option value="current_year">Tahun berjalan</option><option value="year">Tahun tertentu</option></select></label>{item.mode==='month' && <label>Bulan<input type="month" aria-label="Bulan nilai awal" value={item.value} onChange={e=>patch({value:e.target.value})}/></label>}{item.mode==='year' && <label>Tahun<input type="number" min="1" max="9998" aria-label="Tahun nilai awal" value={item.value} onChange={e=>patch({value:e.target.value})}/></label>}</> : target && <GlobalFilterValues card={target} column={item.column} value={item.value} onChange={value=>patch({value})} nativeDraft={nativeDraft} viewerDashboardId={viewerDashboardId}/>}
            <button type="button" onClick={()=>setEditingDefaultId('')}>Selesai</button>
          </div>;
        })}
        </>}</>}<button className="dd-clear-selection" type="button" onClick={()=>setSettingsOpen(false)}>Tutup</button></div></aside></div>, document.fullscreenElement ?? document.body)}
    </div>
    </DashboardPresentation>}
  </section>;
}
