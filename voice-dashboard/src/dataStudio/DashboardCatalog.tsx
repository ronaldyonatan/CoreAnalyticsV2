import { coreConfirm } from '../components/coreDialog';
import { useCallback, useEffect, useState } from 'react';
import { readNavigation, writeNavigation } from '../navigationSession';
import DashboardDesigner from './DashboardDesigner';
import DashboardBuildNotice from './DashboardBuildNotice';
import DashboardPublication from './DashboardPublication';
import NativeObjectSharing from './NativeObjectSharing';
import { nativeProviderTrial } from './datasetCatalog';
import OwnershipGrid from './OwnershipGrid';
import './ownership-all-modules.css';
import { dashboardApi, hydrateDashboard, DashboardApiError, dashboardDesignerPath } from './dashboardPersistence';
import type { DashboardDocument, LoadedDashboard } from './dashboardPersistence';
import CompactCatalogFilters from './CompactCatalogFilters';
import { UniverseToolbar, UniverseInspector } from '../design-system/components/universe';
import './datasets-compact.css';
import './datasets-detail-layout-fix.css';
import './datasets-responsive-layout.css';
import './dashboard-catalog.css';

const NATIVE_DRAFTS = import.meta.env.VITE_STUDIO_NATIVE_DASHBOARD_DRAFTS === 'YES_LOCAL_ONLY';
const draftPath = (native?: boolean) => dashboardDesignerPath(native === true);
type Draft = { native?: boolean; id: string; name: string; dirty: boolean; remoteId?: string; version?: number; accessLevel?: number; editorCreated: boolean; initial?: LoadedDashboard };
type RemoteDashboard = {dashboard_id:string;dashboard_name:string;version:number;access_level?:number};

type DraftEditorProps = {
  draft: Draft;
  active: boolean;
  startInEditor: boolean;
  onBack: () => void;
  onChange: (id: string, update: Partial<Pick<Draft, 'name' | 'dirty'>>) => void;
  onSave: (draft: Draft, name: string, document: DashboardDocument) => Promise<void>;
};

function DraftEditor({ draft, active, startInEditor, onBack, onChange, onSave }: DraftEditorProps) {
  const updateDirty = useCallback((dirty: boolean) => onChange(draft.id, { dirty }), [draft.id, onChange]);
  const updateName = useCallback((name: string) => onChange(draft.id, { name }), [draft.id, onChange]);
  return <div hidden={!active}><DashboardDesigner startInEditor={startInEditor} dashboardId={draft.remoteId} nativeDraft={draft.native} initial={draft.initial} onSave={(name,document) => onSave(draft,name,document)} onBack={onBack} onDirtyChange={updateDirty} onNameChange={updateName} /></div>;
}

function DashboardMark() {
  return <span className="dashboard-catalog-mark" aria-hidden="true"><svg width="21" height="21" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><rect x="3" y="3" width="18" height="18" rx="2"/><path d="M3 9h18M10 9v12"/></svg></span>;
}

export default function DashboardCatalog({ onDirtyChange, initialDashboardId, initialDashboardNative = false, userId }: { onDirtyChange?: (dirty: boolean) => void; initialDashboardId?: string; initialDashboardNative?: boolean; userId?: string }) {
  const [restored] = useState(() => readNavigation<{ dashboardId?: string; native?: boolean }>('studio-dashboard', userId));
  const resumeId = initialDashboardId || restored?.dashboardId;
  const resumeNative = initialDashboardId ? initialDashboardNative : !!restored?.native;
  const [drafts, setDrafts] = useState<Draft[]>([]);
  const [active, setActive] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [catalogError, setCatalogError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(Boolean(resumeId));
  useEffect(() => {
    let cancelled=false;
    const requests: Promise<Array<RemoteDashboard & { native: boolean }>>[] = [];
    if (!nativeProviderTrial) requests.push(dashboardApi<RemoteDashboard[]>('/designer/dashboards').then(items => {if (!Array.isArray(items)) throw new Error('DASHBOARD_SERVICE_UNAVAILABLE'); return items.map(item => ({...item, native:false}));}));
    if (NATIVE_DRAFTS) requests.push(dashboardApi<Array<{dashboard_id:string;name:string;version:number;access_level?:number}>>('/native-designer/dashboards').then(items => {if (!Array.isArray(items)) throw new Error('DASHBOARD_SERVICE_UNAVAILABLE'); return items.map(item => ({...item,dashboard_name:item.name,native:true}));}));
    Promise.allSettled(requests).then(results => {
      if (cancelled) return;
      if (results.some(result => result.status === 'rejected' && ((result.reason instanceof DashboardApiError && [401,403].includes(result.reason.status)) || /AUTH_REQUIRED|HTTP_401|HTTP_403|DATA_STUDIO_FORBIDDEN/.test(String(result.reason))))) {
        setDrafts(existing => existing.filter(item => !item.remoteId)); setCatalogError('Sesi atau akses dashboard tidak tersedia. Silakan masuk kembali.'); setLoading(false); return;
      }
      const incoming: Draft[] = [];
      results.forEach(result => {
        if (result.status === 'fulfilled') incoming.push(...result.value.map(item => ({id:item.dashboard_id,remoteId:item.dashboard_id,name:item.dashboard_name,version:item.version,accessLevel:item.access_level ?? 30,dirty:false,editorCreated:false,native:item.native})));
      });
      setDrafts(existing => [...existing, ...incoming.filter(item => !existing.some(draft => draft.remoteId === item.remoteId))]);
      if (results.some(result => result.status === 'rejected')) setCatalogError('Sebagian penyimpanan dashboard tidak tersedia; daftar yang terlihat mungkin belum lengkap.');
      setLoading(false);
    });
    return () => {cancelled=true;};
  }, []);
  useEffect(() => {
    if (!resumeId) return;
    let cancelled = false;
    if (resumeNative && !NATIVE_DRAFTS) {setCatalogError('Draft dashboard belum tersedia.');setBusy(false);return;}
    dashboardApi<{name:string;version:number;access_level?:number;document:DashboardDocument}>(`${draftPath(resumeNative)}/${encodeURIComponent(resumeId)}`)
      .then(async stored => { if ((stored.access_level ?? 30) < 20) throw new Error('DASHBOARD_EDIT_DENIED'); return {stored, initial: await hydrateDashboard(stored.name, stored.document, undefined, resumeNative)}; })
      .then(({stored, initial}) => {
        if (cancelled) return;
        const draft: Draft = {id:resumeId, remoteId:resumeId, name:stored.name, version:stored.version, accessLevel:stored.access_level ?? 30, dirty:false, editorCreated:true, native:resumeNative, initial};
        setDrafts(existing => [draft, ...existing.filter(item => item.id !== resumeId)]);
        setActive(resumeId);
        writeNavigation('studio-dashboard', userId, { dashboardId:resumeId, native:resumeNative });
      })
      .catch(() => { if (!cancelled) setCatalogError('Dashboard tidak dapat dibuka untuk diedit. Pastikan Anda memiliki akses dan sumber datanya tersedia.'); })
      .finally(() => { if (!cancelled) setBusy(false); });
    return () => {cancelled = true;};
  }, [resumeId, resumeNative, userId]);
  const dirty = drafts.some(draft => draft.dirty);
  useEffect(() => { onDirtyChange?.(dirty); return () => onDirtyChange?.(false); }, [dirty, onDirtyChange]);
  const changeDraft = useCallback((id: string, update: Partial<Pick<Draft, 'name' | 'dirty'>>) => {
    setDrafts(items => items.map(item => item.id === id && (('name' in update && item.name !== update.name) || ('dirty' in update && item.dirty !== update.dirty)) ? { ...item, ...update } : item));
  }, []);
  const back = useCallback(() => { setActive(null); writeNavigation('studio-dashboard', userId, {}); }, [userId]);
  const create = () => {
    setNotice('');
    writeNavigation('studio-dashboard', userId, {});
    const id = crypto.randomUUID();
    setDrafts(items => [{ id, name: 'Dashboard baru', dirty: false, editorCreated: true, native: NATIVE_DRAFTS }, ...items]);
    setActive(id);
  };
  const saveDraft = async (draft: Draft, name: string, document: DashboardDocument) => {
    const result = draft.remoteId
      ? await dashboardApi<{dashboard_id:string;version:number}>(`${draftPath(draft.native)}/${encodeURIComponent(draft.remoteId)}`, 'PUT', {name,document,expected_version:draft.version})
      : await dashboardApi<{dashboard_id:string;version:number}>(draftPath(draft.native), 'POST', {name,document,dashboard_id:draft.id});
    if (result.dashboard_id?.toLowerCase() !== (draft.remoteId || draft.id).toLowerCase() || !Number.isInteger(result.version)) throw new Error('DASHBOARD_SERVICE_UNAVAILABLE');
    setDrafts(items => items.map(item => item.id === draft.id ? {...item,remoteId:result.dashboard_id,version:result.version} : item));
    writeNavigation('studio-dashboard', userId, { dashboardId:result.dashboard_id, native:!!draft.native });
    setCatalogError('');
    setNotice('Dashboard berhasil disimpan.');
  };
  const open = async (draft: Draft) => {
    if (busy || (draft.remoteId && (draft.accessLevel ?? 30) < 20)) return;
    setNotice('');
    if (draft.editorCreated) {setActive(draft.id); writeNavigation('studio-dashboard', userId, draft.remoteId ? { dashboardId:draft.remoteId, native:!!draft.native } : {}); return;}
    if (!draft.remoteId) return;
    setBusy(true); setCatalogError('');
    try {
      const stored = await dashboardApi<{name:string;version:number;document:DashboardDocument}>(`${draftPath(draft.native)}/${encodeURIComponent(draft.remoteId)}`);
      const initial = await hydrateDashboard(stored.name,stored.document,undefined,draft.native);
      setDrafts(items => items.map(item => item.id === draft.id ? {...item,name:stored.name,version:stored.version,initial,editorCreated:true} : item));
      setActive(draft.id);
      writeNavigation('studio-dashboard', userId, { dashboardId:draft.remoteId, native:!!draft.native });
    } catch (error) {setCatalogError(`Dashboard tidak dapat dibuka. Pastikan chart dan dataset masih tersedia dan dapat diakses (${error instanceof Error ? error.message : 'DASHBOARD_SERVICE_UNAVAILABLE'}).`);}
    finally {setBusy(false);}
  };
  const remove = async (draft: Draft) => {
    if (draft.remoteId && (draft.accessLevel ?? 30) < 30) return;
    if (!await coreConfirm(`Hapus ${draft.remoteId ? 'dashboard' : 'draft'} “${draft.name.trim() || 'Dashboard baru'}”?`)) return;
    if (busy) return;
    setBusy(true); setCatalogError('');
    try {
      if (draft.remoteId) await dashboardApi(`${draftPath(draft.native)}/${encodeURIComponent(draft.remoteId)}`, 'DELETE', {expected_version:draft.version});
      setDrafts(items => items.filter(item => item.id !== draft.id));
      if (selectedId === draft.id) setSelectedId(null);
    } catch (error) {setCatalogError(`Dashboard tidak dapat dihapus (${error instanceof Error ? error.message : 'DASHBOARD_SERVICE_UNAVAILABLE'}).`);}
    finally {setBusy(false);}
  };
  const filtered = drafts.filter(draft => (draft.name.trim() || 'Dashboard baru').toLowerCase().includes(search.toLowerCase().trim()));
  const selected = drafts.find(draft => draft.id === selectedId);
  return <>
    <DashboardBuildNotice active={active} dirty={dirty}/>
    {active === null && <section className="datasets-page datasets-page-catalog dashboard-catalog" aria-label="Daftar dashboard">
      <div className="datasets-catalog">
        <UniverseToolbar className="datasets-catalog-heading datasets-catalog-heading-compact">
          <div className="datasets-catalog-identity"><h1>Dashboards <span className="datasets-count">{drafts.length}</span></h1></div>
          <div className="datasets-catalog-actions"><button type="button" className="datasets-action datasets-catalog-create" onClick={create}>+ <span>Dashboard baru</span></button></div>
        </UniverseToolbar>
        <CompactCatalogFilters query={search} onQuery={setSearch} placeholder="Cari dashboard…" filters={[]} />
        {catalogError && <p className="datasets-message" role="alert">{catalogError}</p>}
        {notice && <p className="datasets-message" role="status">{notice}</p>}
        {(loading || (busy && initialDashboardId)) && <p className="datasets-message" role="status">Memuat dashboard…</p>}
        {!drafts.length && (loading || catalogError) ? null : !drafts.length ? <div className="datasets-empty"><strong>Belum ada dashboard</strong><p>Buat dashboard pertama dari Chart Library.</p><button type="button" className="datasets-action" onClick={create}>+ Dashboard baru</button></div>
          : !filtered.length ? <div className="datasets-empty">Tidak ada dashboard yang cocok dengan pencarian.</div>
          : <div className="datasets-catalog-grid"><ul className="datasets-catalog-list">{filtered.map(draft => <li key={draft.id} className="datasets-row-shell dashboard-row-shell">
            <button type="button" className={`datasets-catalog-row${selectedId === draft.id ? ' is-selected' : ''}`} aria-pressed={selectedId === draft.id} onClick={() => setSelectedId(draft.id)} onDoubleClick={() => void open(draft)}>
              <DashboardMark />
              <span className="datasets-catalog-name"><strong>{draft.name.trim() || 'Dashboard baru'}</strong><small>{draft.native ? 'Dashboard pribadi' : 'Dashboard Designer'}</small></span>
              <span className="ca-catalog-metadata"><small>Status</small><strong>{draft.remoteId && !draft.dirty ? 'Tersimpan' : 'Draft'}</strong></span>
              <span className="ca-catalog-metadata"><small>Penyimpanan</small><strong>{draft.remoteId ? 'CoreAnalytics' : 'Sesi ini'}</strong></span>
              <span className="datasets-mode-label">{draft.remoteId && !draft.dirty ? 'SAVED' : 'DRAFT'}</span>
            </button>
            <div className="studio-ownership-dataset">{draft.remoteId && draft.native
              ? <NativeObjectSharing kind="DASHBOARD" id={draft.remoteId} compact/> : draft.remoteId && !draft.native ? (draft.accessLevel === 20 ? <span className="dashboard-shared-badge" title="Dashboard dibagikan kepada Anda">Shared</span> : <OwnershipGrid objectType="DASHBOARD" objectId={draft.remoteId}/>) : <span className="studio-owner-unavailable" title={draft.native ? 'Draft hanya tersedia untuk pemilik' : 'Simpan dashboard untuk mengatur akses'}>—</span>}</div>
          </li>)}</ul>
          <UniverseInspector className="datasets-detail dashboard-catalog-inspector">
            {selected ? <>
              <div className="ca-dataset-detail-header">
                <div className="ca-dataset-detail-actions">
                  <button type="button" className="datasets-action datasets-open-explorer"
                    disabled={busy || (!!selected.remoteId && (selected.accessLevel ?? 30) < 20)}
                    onClick={() => void open(selected)}>Buka dashboard ↗</button>
                </div>
              </div>
              <div className="ca-dataset-detail-body">
                <div className="deck-inspector-title dashboard-inspector-title">
                  <DashboardMark />
                  <h2>{selected.name.trim() || 'Dashboard baru'}</h2>
                </div>
                <dl className="dashboard-inspector-metadata">
                  <dt>Status</dt><dd>{selected.remoteId && !selected.dirty ? 'Tersimpan' : 'Draft'}</dd>
                  <dt>Penyimpanan</dt><dd>{selected.remoteId ? 'CoreAnalytics' : 'Sesi ini'}</dd>
                </dl>
                {selected.native && selected.remoteId && selected.version && (selected.accessLevel ?? 30) >= 30 &&
                  <DashboardPublication key={selected.remoteId} id={selected.remoteId}
                    version={selected.version} dirty={selected.dirty} disabled={busy}/>}
                {(!selected.remoteId || (selected.accessLevel ?? 30) === 30) &&
                  <div className="u-dataset-inspector-actions">
                    <button type="button" className="u-dataset-action is-danger" disabled={busy}
                      onClick={() => void remove(selected)}>{selected.remoteId ? 'Hapus dashboard' : 'Hapus draft'}</button>
                  </div>}
              </div>
            </> : <div className="deck-empty">
              <DashboardMark />
              <p>Pilih dashboard untuk melihat detail dan tindakan yang tersedia.</p>
            </div>}
          </UniverseInspector>
          </div>}
      </div>
    </section>}
    {drafts.filter(draft => draft.editorCreated).map(draft => <DraftEditor key={draft.id} draft={draft} startInEditor={draft.id === initialDashboardId} active={active === draft.id} onBack={back} onChange={changeDraft} onSave={saveDraft} />)}
  </>;
}
