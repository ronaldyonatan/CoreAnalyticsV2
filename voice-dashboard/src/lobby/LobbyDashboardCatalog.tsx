import { createPortal } from 'react-dom';
import { useEffect, useRef, useState } from 'react';
import { readNavigation, writeNavigation } from '../navigationSession';
import DashboardDesigner from '../dataStudio/DashboardDesigner';
import { dashboardApi, hydrateDashboard, loadLobbyDashboards, dashboardDesignerPath } from '../dataStudio/dashboardPersistence';
import type { DashboardDocument, LoadedDashboard, DashboardCatalogEntry } from '../dataStudio/dashboardPersistence';
import CompactCatalogFilters from '../dataStudio/CompactCatalogFilters';
import { UniverseToolbar, UniverseInspector } from '../design-system/components/universe';
import '../dataStudio/datasets-compact.css';
import '../dataStudio/datasets-detail-layout-fix.css';
import '../dataStudio/datasets-responsive-layout.css';
import '../dataStudio/dashboard-catalog.css';

type Legacy = {id:string;label:string};
type Item = {id:string;name:string;accessLevel?:number;publishedVersion?:number;kind:'legacy'|'saved'|'native'};
const NATIVE_DRAFTS = import.meta.env.VITE_STUDIO_NATIVE_DASHBOARD_DRAFTS === 'YES_LOCAL_ONLY';

/** The DEV gateway currently returns only dashboards owned by this user. */
export default function LobbyDashboardCatalog({ onEdit, legacy, onOpenLegacy, canStudio, userId }: { onEdit?: (id: string, native?: boolean) => void; legacy:Legacy[]; onOpenLegacy:(id:string)=>void; canStudio:boolean; userId?:string }) {
  const mounted = useRef(false);
  const [restored] = useState(() => readNavigation<{id?:string;kind?:'saved'|'native'}>('lobby-dashboard',userId));
  const restorePending = useRef(!!restored?.id);
  const [entries, setEntries] = useState<DashboardCatalogEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [opened, setOpened] = useState<{id:string; dashboard:LoadedDashboard; accessLevel:number;native:boolean} | null>(null);
  const [busy, setBusy] = useState(false);
  const viewerRef = useRef<HTMLDivElement>(null);
  useEffect(() => { if (opened) viewerRef.current?.focus(); }, [opened]);
  useEffect(() => {
    let live = true; mounted.current = true;
    setEntries([]); setLoading(true); setError('');
    loadLobbyDashboards(NATIVE_DRAFTS && canStudio).then(result => { if (live) {setEntries(result.entries);setError(result.notices.join(' '));} })
      .catch(() => { if (live) setError('Dashboard tersimpan belum dapat dimuat.'); })
      .finally(() => { if (live) setLoading(false); });
    return () => { live = false; mounted.current = false; };
  }, [canStudio]);
  const open = async (item: Item) => {
    if (busy) return;
    if (item.kind === 'legacy') { onOpenLegacy(item.id); return; }
    setBusy(true); setError('');
    try {
      const native=item.kind==='native';
      const stored = await dashboardApi<{name:string; document:DashboardDocument;access_level?:number}>(dashboardDesignerPath(native,item.id) + (native ? '/view' : ''));
      const dashboard = await hydrateDashboard(stored.name, stored.document, native ? undefined : item.id, native);
      if (mounted.current) { setOpened({id:item.id, dashboard, accessLevel:stored.access_level ?? item.accessLevel ?? 30,native}); writeNavigation('lobby-dashboard',userId,{id:item.id,kind:item.kind}); }
    } catch { if (mounted.current) setError('Dashboard tidak dapat dibuka. Pastikan chart dan dataset masih dapat diakses.'); }
    finally { if (mounted.current) setBusy(false); }
  };
  useEffect(() => {
    if (loading || !restorePending.current) return;
    restorePending.current = false;
    const entry = entries.find(item => item.dashboard_id === restored?.id && (item.provider === 'native' ? 'native' : 'saved') === restored.kind);
    if (entry) void open({id:entry.dashboard_id,name:entry.dashboard_name,accessLevel:entry.access_level,kind:restored!.kind!});
  }, [loading, entries]);
  if (opened) return createPortal(<div ref={viewerRef} tabIndex={-1} className="studio-workspace studio-dashboard-viewer" role="dialog" aria-modal="true" aria-label={opened.dashboard.name} onKeyDown={event => { event.stopPropagation(); if (event.key !== 'Tab') return; const controls = Array.from(viewerRef.current?.querySelectorAll<HTMLElement>('button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), a[href], [tabindex]:not([tabindex="-1"])') ?? []).filter(el => el.getClientRects().length > 0); if (!controls.length) { event.preventDefault(); return; } const first = controls[0], last = controls[controls.length - 1]; if (event.shiftKey && (document.activeElement === first || document.activeElement === viewerRef.current)) { event.preventDefault(); last.focus(); } else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); } }}><DashboardDesigner initial={opened.dashboard} nativeDraft={opened.native} viewerDashboardId={opened.native ? undefined : opened.id} readOnly onBack={() => {setOpened(null);writeNavigation('lobby-dashboard',userId,{});}} onRequestEdit={canStudio && opened.accessLevel >= 20 && onEdit ? () => onEdit(opened.id,opened.native) : undefined}/></div>, document.body);
  const items:Item[] = [...legacy.map(item => ({id:item.id,name:item.label,kind:'legacy' as const})), ...entries.map(item => ({id:item.dashboard_id,name:item.dashboard_name,accessLevel:item.access_level ?? 30,publishedVersion:item.publishedVersion,kind:item.provider === 'native' ? 'native' as const : 'saved' as const}))];
  return <DashboardList items={items} loading={loading} error={error} busy={busy} canStudio={canStudio} onEdit={onEdit} open={open}/>;
}

/** Presentation only. Each session supplies its own authorized catalog and data loader. */
export function DashboardList({items,loading,error,busy,canStudio=false,onEdit,open,organization}:{
  items:Item[]; loading:boolean; error:string; busy:boolean; canStudio?:boolean;
  onEdit?:(id:string,native?:boolean)=>void; open:(item:Item)=>void; organization?:string;
}) {
  const [query, setQuery] = useState('');
  const [kind, setKind] = useState('');
  const [selected, setSelected] = useState<string | null>(null);
  const filtered = items.filter(item => (!kind || item.kind === kind) && item.name.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()));
  const chosen = items.find(item => `${item.kind}:${item.id}` === selected);
  return <section className="datasets-page datasets-page-catalog dashboard-catalog" aria-label="Daftar dashboard"><div className="datasets-catalog">
    <UniverseToolbar className="datasets-catalog-heading datasets-catalog-heading-compact"><div className="datasets-catalog-identity"><h1>{organization?'Dashboard Library':'Dashboards'} <span className="datasets-count">{items.length}</span></h1></div></UniverseToolbar>
    <CompactCatalogFilters query={query} onQuery={setQuery} placeholder="Cari dashboard…" filters={organization?[]:[{id:'kind',label:'Jenis',value:kind,onChange:setKind,options:[{value:'legacy',label:'Dashboard aplikasi'},{value:'saved',label:'Dashboard tersimpan'},...(NATIVE_DRAFTS && canStudio ? [{value:'native',label:'Dashboard pribadi'}] : [])]}]}/>
    {loading && <p className="datasets-message" role="status">Memuat dashboard…</p>}{error && <p className="datasets-message" role="alert">{error}</p>}
    {!loading && !items.length && !error ? <div className="datasets-empty">Belum ada dashboard yang tersedia.</div> : !filtered.length && !loading && items.length ? <div className="datasets-empty">Dashboard tidak ditemukan.</div> : <div className="datasets-catalog-grid"><ul className="datasets-catalog-list">{filtered.map(item => <li key={`${item.kind}:${item.id}`} className="datasets-row-shell dashboard-row-shell"><button type="button" className={`datasets-catalog-row${selected === `${item.kind}:${item.id}` ? ' is-selected' : ''}`} aria-pressed={selected === `${item.kind}:${item.id}`} onClick={() => setSelected(`${item.kind}:${item.id}`)} onDoubleClick={() => void open(item)}>
      <span className="dashboard-catalog-mark" aria-hidden="true"><svg width="21" height="21" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><rect x="3" y="3" width="18" height="18" rx="2"/><path d="M3 9h18M10 9v12"/></svg></span><span className="datasets-catalog-name"><strong>{item.name}</strong><small>{item.kind === 'legacy' ? 'Dashboard aplikasi' : item.kind === 'native' ? (item.publishedVersion ? `Terbit · versi ${item.publishedVersion}` : 'Draft pribadi') : 'Dashboard tersimpan'}</small></span><span className="ca-catalog-metadata"><small>Jenis</small><strong>{item.kind === 'legacy' ? 'Aplikasi' : 'Designer'}</strong></span><span className="datasets-mode-label">{item.kind === 'legacy' ? 'APLIKASI' : item.kind === 'native' ? (item.publishedVersion ? 'TERBIT' : 'DRAFT') : 'SAVED'}</span><span aria-hidden="true">↗</span></button></li>)}</ul>
      <UniverseInspector className="datasets-detail">{chosen ? <><div className="ca-dataset-detail-header"><div className="ca-dataset-detail-actions"><span className="datasets-eyebrow">DASHBOARD DETAILS</span><button type="button" className="datasets-action datasets-open-explorer" data-board="open" disabled={busy} onClick={() => void open(chosen)}>{busy ? 'Memuat…' : 'Buka dashboard ↗'}</button></div></div><div className="ca-dataset-detail-body"><div className="deck-inspector-kicker">CORE ANALYTICS / DASHBOARD</div><div className="deck-inspector-title"><span className="deck-inspector-symbol" aria-hidden="true">◈</span><div><h2>{chosen.name}</h2><small>{chosen.kind === 'legacy' ? 'Dashboard aplikasi' : chosen.kind === 'native' ? (chosen.publishedVersion ? `Terbit · versi ${chosen.publishedVersion}` : 'Draft pribadi') : 'Dashboard tersimpan'}</small></div></div><div className="deck-inspector-section">DETAILS</div><dl><dt>Jenis</dt><dd>{chosen.kind === 'legacy' ? 'Aplikasi' : 'Dashboard Designer'}</dd>{organization&&<><dt>Organisasi</dt><dd>{organization}</dd></>}<dt>Akses</dt><dd>Lihat</dd></dl>{chosen.kind !== 'legacy' && (chosen.accessLevel ?? 0) >= 20 && canStudio && onEdit && <button type="button" className="datasets-action" onClick={() => onEdit(chosen.id,chosen.kind === 'native')}>✎ Edit di Data Studio</button>}</div></> : <div className="deck-empty"><span className="deck-empty-symbol" aria-hidden="true">◎</span><span className="deck-inspector-kicker">CORE ANALYTICS</span><h2>Dashboard details</h2><p>Pilih dashboard untuk melihat detail.</p></div>}</UniverseInspector></div>}
  </div></section>;
}
