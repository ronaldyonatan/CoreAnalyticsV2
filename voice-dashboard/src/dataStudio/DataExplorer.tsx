import { useStudioTabTransition } from './useStudioTabTransition';
import { trackStudioRun } from './studioRunState';
import { typesenseDatasetError } from './typesenseDatasetErrors';
import { UniverseHeader, UniverseTable, UniverseTabs, UniverseInspector, UniverseCatalogButton, UniverseToolbar } from '../design-system/components/universe';
import './dataset-overview.css';
import ParquetStorageDelete from './ParquetStorageDelete';
import OwnershipPicker from './OwnershipPicker';
import './ownership-picker.css';
import './ownership-ui-fix.css';
import { isQueryDataset, isNativeDataset, isNativeStoredDataset, nativeStoredUrl, isNativePipelineOutput, loadDatasetCatalog, nativeDatasetUrl, parquetPreviewUrl, nativeConnectionsBase, nativeProviderTrial } from './datasetCatalog';
import type { CatalogDataset as Dataset } from './datasetCatalog';
import { useEffect, useMemo, useRef, useState } from 'react';
import SearchPicker from './SearchPicker';
import ColumnFilter from './ColumnFilter';
import type { ColumnFilterValue, ColumnFilters } from './ColumnFilter';
import SavedQueryDetails from './SavedQueryDetails';

type Column = { name: string; type: string };
type Sort = { column: string; direction: 'asc' | 'desc' };
type Preview = { columns: Column[]; preview_columns: Column[]; rows: (string | null)[][]; has_more: boolean; omitted_columns: number; page: number; stable_order: boolean; dataset_name?:string; total_rows?:number; truncated_cells?:boolean };
async function get(url: string, signal: AbortSignal) {
  const response = await fetch(url, { credentials: 'include', cache: 'no-store', signal });
  const result = await response.json().catch(() => ({}));
  if (!response.ok || result.success === false) throw new Error(result.code || `HTTP_${response.status}`);
  return result.data;
}
export async function loadSavedQuery(id: string, signal: AbortSignal): Promise<{query:string;dialect:string}> {
  return get(`/voice-api/api/studio/datasets/${encodeURIComponent(id)}/query-definition`, signal);
}
export async function refreshSavedQuery(id: string): Promise<string | undefined> {
  const csrf = document.cookie.split('; ').find(value => value.startsWith('core_csrf='));
  const response = await fetch(`/voice-api/api/studio/datasets/${encodeURIComponent(id)}/ingest`, {
    method: 'POST', credentials: 'include', cache: 'no-store',
    headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrf ? decodeURIComponent(csrf.slice(10)) : '' },
    body: JSON.stringify({}),
  });
  const result = await response.json().catch(() => ({}));
  if (!response.ok || result.success === false) throw new Error(result.code || `HTTP_${response.status}`);
  if(typeof result.data?.run_id==='string')trackStudioRun('ingest',{...result.data,dataset_id:id,status:result.data.status||'QUEUED'});
  return typeof result.data?.run_id === 'string' ? result.data.run_id : undefined;
}
async function fetchPreview(id: string, page: number, filters: ColumnFilters, sort: Sort | null, parquet:boolean, stored:boolean, signal: AbortSignal, nativeUrl?: string, nativeOutput=false) {
  if (parquet) return get(parquetPreviewUrl(id,page,nativeOutput),signal);
  if (stored) return get(`${nativeUrl ?? `/voice-api/api/studio/datasets/${encodeURIComponent(id)}`}/preview?page=${page}`,signal);
  const csrf = document.cookie.split('; ').find(value => value.startsWith('core_csrf='));
  const response = await fetch(nativeUrl ? `${nativeUrl}/preview` : `/voice-api/api/studio/datasets/${encodeURIComponent(id)}/preview`, { method: 'POST', credentials: 'include', cache: 'no-store', signal, headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrf ? decodeURIComponent(csrf.slice(10)) : '' }, body: JSON.stringify({ page, filters, sort }) });
  const result = await response.json().catch(() => ({}));
  if (!response.ok || result.success === false) throw new Error(result.code || `HTTP_${response.status}`);
  return result.data;
}
export default function DataExplorer({ initialDatasetId = '', initialParquet = false, onBackToDatasets, embedded = false, initialTab = 'overview', initialDataset }: { initialDataset?: Dataset; initialDatasetId?: string; initialParquet?: boolean; onBackToDatasets?: () => void; embedded?: boolean; initialTab?: 'overview' | 'data' | 'sql' }) {
  const [datasets, setDatasets] = useState<Dataset[]>([]);
  const [connectionTypes, setConnectionTypes] = useState<Record<string, string>>({});
  const [id, setId] = useState(initialDatasetId);
  const [catalogNotices,setCatalogNotices]=useState<string[]>([]);
  const [catalogQuery, setCatalogQuery] = useState('');
  const [preview, setPreview] = useState<Preview | null>(null);
  const [tab, setTab] = useState<'overview'|'data'|'sql'>(initialTab);
  const { contentRef: tabContentRef, transition: transitionTab } = useStudioTabTransition();
  const switchTab = (next: 'overview'|'data'|'sql') => {
    if (next === tab) return;
    const order = ['overview', 'data', 'sql'];
    transitionTab(() => { setTab(next); if (next === 'data') { setBusy(true); setError(''); } }, order.indexOf(next) < order.indexOf(tab) ? 'back' : 'forward');
  };
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [sorting, setSorting] = useState(false);
  const [error, setError] = useState('');
  const [catalogError, setCatalogError] = useState('');
  const [attempt, setAttempt] = useState(0);
  const [page, setPage] = useState(1);
  const [sort, setSort] = useState<Sort | null>(null);
  const [columnWidths, setColumnWidths] = useState<Record<string, number>>({});
  const [localFilters, setLocalFilters] = useState<ColumnFilters>({});
  const [filters, setFilters] = useState<ColumnFilters>({});
  const [openFilter, setOpenFilter] = useState<{ column: string; trigger: HTMLElement } | null>(null);
  const resizeRef = useRef<{ pointerId: number; key: string; startX: number; startWidth: number } | null>(null);
  const widths = useMemo(() => preview?.preview_columns.map((column, index) => {
    const longest = Math.max(column.name.length, column.type.length, ...preview.rows.map(row => String(row[index] ?? 'NULL').length));
    return columnWidths[column.name] ?? Math.max(96, Math.min(280, longest * 7 + 36));
  }) ?? [], [preview, columnWidths]);
  const setWidth = (key: string, value: number) => setColumnWidths(previous => ({ ...previous, [key]: Math.max(72, Math.min(800, Math.round(value))) }));
  useEffect(() => {
    const controller = new AbortController();
    // Embedded preview already has catalog metadata from the dataset page.
    // Preserve STORED routing even if the catalog temporarily cannot be reloaded.
    if (embedded && initialDataset) {
      setDatasets([initialDataset]);
      setLoading(false);
      return () => controller.abort();
    }
    const connectionUrl = nativeProviderTrial ? nativeConnectionsBase : '/voice-api/api/studio/connections';
    Promise.allSettled([get(connectionUrl, controller.signal), loadDatasetCatalog(controller.signal, true)]).then(([connections, catalog]) => {
      if (controller.signal.aborted) return;
      if (connections.status === 'fulfilled' && Array.isArray(connections.value)) {
        setConnectionTypes(Object.fromEntries(connections.value.filter(row => row.connection_id && (row.connector_type || row.connection_type))
          .map(row => [String(row.connection_id).toLowerCase(), String(row.connector_type || row.connection_type)])));
      }
      if (catalog.status === 'fulfilled') { setDatasets(catalog.value.items); setCatalogNotices(catalog.value.notices); }
      else setCatalogError(catalog.reason instanceof Error ? catalog.reason.message : 'DATASET_METADATA_UNAVAILABLE');
      if (connections.status === 'rejected') setCatalogNotices(previous => [...previous, 'Jenis koneksi belum dapat dimuat. Katalog dataset tetap dapat digunakan.']);
    }).finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [embedded, initialDataset]);
  const selected = datasets.find(item => item.dataset_id === id);
  const parquet = selected?.access_mode === 'PARQUET' || (id === initialDatasetId && initialParquet);
  const stored = selected?.access_mode === 'STORED';
  const nativeUrl = selected && isNativeDataset(selected)
    ? nativeDatasetUrl(selected.connection_id, selected.dataset_id)
    : isNativeStoredDataset(selected) ? nativeStoredUrl(id) : undefined;
  const nativeOutput = isNativePipelineOutput(selected);
  const storedSnapshotTime = selected?.last_ingested_at;
  const readOnly = parquet || stored;
  const shownRows = useMemo(() => {
    if (!preview) return [];
    if (!readOnly) return preview.rows;
    return preview.rows.filter(row => Object.entries(localFilters).every(([name, filter]) => {
      const index = preview.preview_columns.findIndex(column => column.name === name);
      if (index < 0) return true;
      const matches = filter.values.includes(row[index]);
      return filter.mode === 'exclude' ? !matches : matches;
    }));
  }, [preview, readOnly, localFilters]);
  const activeFilters = readOnly ? localFilters : filters;
  useEffect(() => { setLocalFilters({}); setOpenFilter(null); }, [id, page, attempt, storedSnapshotTime]);
  useEffect(() => {
    const controller = new AbortController();
    if (!id || tab !== 'data' || loading) return () => controller.abort();
    if (nativeProviderTrial && !nativeUrl && !nativeOutput) {
      setPreview(null); setBusy(false); setSorting(false); setError('DATASET_PREVIEW_UNAVAILABLE');
      return () => controller.abort();
    }
    setBusy(true);
    setError('');
    fetchPreview(id, page, filters, sort, parquet, stored, controller.signal, nativeUrl, nativeOutput).then(data => { if (!controller.signal.aborted) setPreview(data); }).catch(err => { if (!controller.signal.aborted) setError(err instanceof Error ? err.message : 'DATASET_PREVIEW_UNAVAILABLE'); }).finally(() => { if (!controller.signal.aborted) { setBusy(false); setSorting(false); } });
    return () => controller.abort();
  }, [id, attempt, page, filters, sort, parquet, stored, tab, loading, nativeUrl, nativeOutput, storedSnapshotTime]);
  const applyFilter = (column: string, value: ColumnFilterValue | null) => { if (readOnly) { setLocalFilters(previous => { const next = {...previous}; if(value) next[column]=value; else delete next[column]; return next; }); return; } setBusy(true); setPreview(null); setError(''); setPage(1); setFilters(previous => { const next = { ...previous }; if (value) next[column] = value; else delete next[column]; return next; }); };
  const sourceType = (dataset: Dataset) => { if (dataset.access_mode==='PARQUET' || dataset.access_mode==='STORED') return 'Parquet'; const type = dataset.connector_type || connectionTypes[String(dataset.connection_id ?? '').toLowerCase()]; return type?.toUpperCase() === 'SQLSERVER' ? 'SQL Server' : type || 'Jenis sumber tidak tersedia'; };
  const visibleDatasets = datasets.filter(item => [item.dataset_name, item.connection_name, item.source_schema, item.source_name, sourceType(item)].some(value => String(value ?? '').toLowerCase().includes(catalogQuery.trim().toLowerCase())));
  const openDataset = (value: string) => { setTab('overview'); setId(value); setSorting(false); setPage(1); setPreview(null); setColumnWidths({}); setFilters({}); setSort(null); setOpenFilter(null); setError(''); setBusy(false); };
  const openData = () => switchTab('data');
  return <section className="datasets-page explorer-page" aria-labelledby={embedded ? undefined : "explorer-title"} aria-label={embedded ? "Data preview" : undefined}>
    {!id && <UniverseHeader className="datasets-header"><div><span className="datasets-eyebrow">DATA STUDIO / DATA EXPLORER</span><h1 id="explorer-title">Explore your data<span>.</span></h1><p>Jelajahi sumber Direct dan dataset Parquet tersimpan.</p></div></UniverseHeader>}
    {id && !embedded && <UniverseToolbar className="explorer-toolbar ca-compact-toolbar"><button type="button" className="explorer-catalog-back" onClick={() => { if (onBackToDatasets) onBackToDatasets(); else openDataset(''); }}>← Semua dataset</button><SearchPicker label="Dataset" placeholder={loading ? 'Memuat dataset…' : 'Cari dataset'} options={datasets.map(item => ({ value: item.dataset_id, label: item.dataset_name, detail: item.connection_name }))} value={id} disabled={loading} onSelect={value => { if (value !== id) openDataset(value); }} />{tab === 'data' && <button type="button" className="universe-refresh-icon datasets-action" disabled={busy || loading} onClick={() => { setBusy(true); setPreview(null); setError(''); setAttempt(value => value + 1); }} aria-label="Muat ulang" data-tooltip="Muat ulang">↻</button>}</UniverseToolbar>}
    {id && !loading && !embedded && <div className="ca-compact-heading">
      <div className="ca-compact-identity"><div className="ca-compact-title-row"><h2 id="explorer-title">{selected?.dataset_name ?? 'Dataset tidak tersedia'}</h2><span className="ca-status-pill">{selected?.storage_status ?? '—'}</span></div><p>{selected ? `${sourceType(selected)} · ${selected.connection_name}` : 'Metadata tidak tersedia di katalog'}</p></div>
      <div className="ca-compact-stats" aria-label="Ringkasan dataset">
        <span><small>Rows</small><strong>{selected?.row_count == null ? '—' : selected.row_count.toLocaleString('id-ID')}</strong></span>
        <span><small>Cards</small><strong>—</strong></span>
        <span className="ca-explorer-ownership"><small>Owner / Access</small>{selected && !nativeUrl && !nativeOutput && <OwnershipPicker key={selected.access_mode === 'PARQUET' && selected.pipeline_id ? selected.pipeline_id : selected.dataset_id} objectType={selected.access_mode === 'PARQUET' && selected.pipeline_id ? 'PIPELINE' : 'DATASET'} objectId={selected.access_mode === 'PARQUET' && selected.pipeline_id ? selected.pipeline_id : selected.dataset_id} fallbackOwner={selected.owner_name}/>}</span>
        <span><small>{readOnly ? 'Output dibuat' : 'Dibuat'}</small><strong>{selected?.created_at ? new Date(selected.created_at).toLocaleDateString('id-ID') : '—'}</strong></span>
      </div>
    </div>}
    {id && !loading && !embedded && <UniverseTabs className="ca-dataset-tabs ca-compact-tabs" aria-label="Dataset detail tabs">
      <button type="button" className={tab === 'overview' ? 'active' : ''} aria-current={tab === 'overview' ? 'page' : undefined} onClick={() => switchTab('overview')}>Overview</button>
      <button type="button" className={tab === 'data' ? 'active' : ''} aria-current={tab === 'data' ? 'page' : undefined} onClick={openData}>Data</button>
      {selected && !isNativeStoredDataset(selected) && isQueryDataset(selected) && <button type="button" className={tab === 'sql' ? 'active' : ''} aria-current={tab === 'sql' ? 'page' : undefined} onClick={() => switchTab('sql')}>SQL</button>}
    </UniverseTabs>}
    <div ref={tabContentRef} className="studio-tab-content">
    {embedded && tab === 'data' && <div className="dataset-data-toolbar"><span className="dataset-data-count">{preview ? `${preview.columns.length} kolom · ${preview.rows.length} baris ditampilkan${preview.total_rows !== undefined ? ` dari ${preview.total_rows.toLocaleString('id-ID')} baris` : ''}` : 'Data preview'}</span><button type="button" className="datasets-action" disabled={busy || loading} onClick={() => { setBusy(true); setPreview(null); setError(''); setAttempt(value => value + 1); }} aria-label="Muat ulang data">↻ Muat ulang</button></div>}
    {id && !loading && selected && !isNativeStoredDataset(selected) && isQueryDataset(selected) && tab === 'sql' && <SavedQueryDetails key={selected.dataset_id} datasetId={selected.dataset_id} load={loadSavedQuery} onRefresh={refreshSavedQuery} initiallyOpen />}
    {id && !loading && selected && tab === 'overview' && <section className="ca-compact-overview" aria-label="Dataset overview">
      <div className="ca-compact-info-row">
        <span><small>Source</small><strong>{isQueryDataset(selected) ? 'SQL Query' : `${selected.source_schema}.${selected.source_name}`}</strong></span>
        <span><small>Run ID / Folder</small><strong className="ca-compact-mono" title={selected?.run_id ?? ''}>{selected?.run_id ?? (readOnly ? '—' : 'Direct SQL')}</strong></span>
        {selected?.run_id && <button type="button" className="ca-compact-copy" onClick={() => navigator.clipboard?.writeText(selected.run_id!)}>Copy ID</button>}

        <button type="button" className="datasets-action ca-compact-view" onClick={openData}>Lihat data →</button>
      </div>
      {selected.access_mode !== 'DIRECT' && !nativeOutput && !isNativeStoredDataset(selected) && <details className="ca-explorer-storage-actions"><summary>Storage actions <span>Penghapusan output Parquet</span></summary><div className="ca-explorer-storage-danger"><p>Menghapus file output Parquet, bukan definisi dataset atau tabel sumber.</p><ParquetStorageDelete dataset={selected} onDeleted={async () => { const result = await loadDatasetCatalog(); setDatasets(result.items); setCatalogNotices(result.notices); setPreview(null); setTab('overview'); setError(''); }}/></div></details>}
      <details className="ca-compact-details" open>
        <summary>Detail teknis &amp; storage <span>Run ID, Output Version, tags, path</span></summary>
        <div className="ca-overview-columns"><div className="ca-overview-panel"><h3>Source &amp; metadata</h3><dl>
          <dt>Mode akses</dt><dd>{readOnly ? 'Parquet (stored)' : 'Direct'}</dd>
          <dt>Connection / Pipeline</dt><dd>{selected?.connection_name ?? '—'}</dd>
          <dt>Source</dt><dd>{isQueryDataset(selected) ? 'SQL Query' : `${selected.source_schema}.${selected.source_name}`}</dd>
          <dt>Dataset ID</dt><dd className="ca-id">{selected?.dataset_id ?? '—'}</dd>
          <dt>Tags</dt><dd>Belum tersedia dari API</dd>
        </dl></div><div className="ca-overview-panel"><h3>Storage information</h3><dl>
          <dt>Format</dt><dd>{readOnly ? 'Parquet' : 'Direct SQL'}</dd>
          <dt>Run ID / folder</dt><dd className="ca-id">{selected?.run_id ?? 'Tidak tersedia untuk dataset Direct'}</dd>
          <dt>Output Version ID</dt><dd className="ca-id">{parquet ? selected?.dataset_id ?? '—' : '—'}</dd>
          <dt>Relative path</dt><dd className="ca-id">{selected?.storage_relative_path ?? 'Belum tersedia dari API'}</dd>
          <dt>Ukuran Parquet</dt><dd>Belum tersedia dari API</dd>
        </dl></div></div>
      </details>
    </section>}
    {tab === 'data' && Object.keys(activeFilters).length > 0 && <div className="explorer-active-filters" aria-label="Filter aktif"><span>Filter aktif</span>{Object.entries(activeFilters).map(([column, filter]) => <button type="button" key={column} aria-label={`Hapus filter ${column}`} onClick={() => applyFilter(column, null)}>{column} · {filter.mode === 'exclude' ? 'Exclude' : 'Include'} ({filter.values.length}) <span aria-hidden="true">×</span></button>)}<button type="button" onClick={() => { if(readOnly) {setLocalFilters({}); return;} setBusy(true); setPreview(null); setError(''); setPage(1); setFilters({}); }}>Hapus semua</button></div>}
    {tab === 'data' && openFilter && <ColumnFilter key={openFilter.column} datasetId={id} endpoint={nativeUrl ? `${nativeUrl}/filter-values` : undefined} column={openFilter.column} filters={activeFilters} localValues={readOnly && preview ? Array.from(new Set(preview.rows.map(row => row[preview.preview_columns.findIndex(col => col.name === openFilter.column)]).filter(value => value !== undefined && (value === null || value.length <= 256)))) : undefined} trigger={openFilter.trigger} onApply={value => applyFilter(openFilter.column, value)} onClose={() => setOpenFilter(null)} />}
    {!loading && catalogNotices.map(notice=><p key={notice} role="status">{notice}</p>)}
    {!loading && catalogError && <div className="datasets-source-error" role="alert">Katalog dataset tidak dapat dimuat ({catalogError}). Tutup lalu buka kembali folder untuk mencoba lagi.</div>}
    {loading && <div className="studio-loading" role="status" aria-live="polite"><span className="studio-loading-spinner" aria-hidden="true" /><strong>Memuat Data Explorer…</strong><span>Mengambil katalog dataset dan metadata koneksi.</span></div>}
    {tab === 'data' && error && <div className="datasets-source-error" role="alert">{typesenseDatasetError(error) || (error === 'STORED_SNAPSHOT_NOT_READY' ? 'Belum ada snapshot ingest yang berhasil untuk dataset ini. Jalankan dan selesaikan ingest, lalu muat ulang data.' : readOnly ? `Hasil tersimpan belum dapat dibuka (${error}). Periksa layanan pembacaan hasil atau coba lagi.` : `Preview tidak tersedia (${error}). Pastikan koneksi aktif dan sumber data dapat dibaca.`)}</div>}
    {!id && !loading && !catalogError && <div className="explorer-catalog"><UniverseInspector className="explorer-catalog-sidebar"><strong>DATASETS</strong><span>● Semua dataset</span></UniverseInspector><div className="explorer-catalog-body"><label className="datasets-search"><span aria-hidden="true">⌕</span><span className="connections-sr-only">Cari dataset</span><input value={catalogQuery} onChange={event => setCatalogQuery(event.target.value)} placeholder="Cari dataset, koneksi, atau sumber" /></label><div className="explorer-catalog-count">{loading ? 'Memuat dataset…' : `${visibleDatasets.length} dataset`}</div>{!loading && !visibleDatasets.length ? <div className="datasets-empty">{datasets.length ? 'Tidak ada dataset yang cocok.' : 'Belum ada dataset yang tersedia.'}</div> : <ul className="explorer-catalog-list">{visibleDatasets.map(item => <li key={item.dataset_id}><UniverseCatalogButton type="button" className="explorer-catalog-row" onClick={() => openDataset(item.dataset_id)}><span className="explorer-catalog-icon" aria-hidden="true">▦</span><span className="explorer-catalog-name"><strong>{item.dataset_name}</strong><small>{sourceType(item)} · {item.source_schema}.{item.source_name}</small></span><span className="explorer-catalog-meta"><small>Connection</small><strong>{item.connection_name}</strong></span><span className="explorer-catalog-meta"><small>Access</small><strong>{item.access_mode==='DIRECT' ? 'Direct' : 'Parquet'}</strong></span><span className="explorer-catalog-open">Buka ↗</span></UniverseCatalogButton></li>)}</ul>}</div></div>}
    {id && tab === 'data' && !loading && !preview && busy && <div className="studio-loading" role="status" aria-live="polite"><span className="studio-loading-spinner" aria-hidden="true" /><strong>Memuat data…</strong><span>Mengambil baris untuk tabel preview.</span></div>}
    {tab === 'data' && preview && (!busy || sorting) && <>{!embedded && <div className="explorer-summary"><div><span className="datasets-eyebrow">{parquet ? 'PARQUET OUTPUT' : stored ? 'STORED DATASET' : 'DIRECT DATASET'}</span><h2>{selected?.dataset_name ?? preview.dataset_name ?? (parquet ? 'Hasil pipeline':'Dataset')}</h2><p>{selected ? `${sourceType(selected)} · ${selected.connection_name} · ${selected.source_schema}.${selected.source_name}` : ''}</p></div><span>{preview.columns.length} kolom · {preview.rows.length} baris ditampilkan{preview.total_rows !== undefined ? ` dari ${preview.total_rows.toLocaleString('id-ID')} baris`:''}</span></div>}
      {readOnly && <p>Urutan sesuai hasil tersimpan. Filter hanya berlaku pada halaman preview ini; filter direset saat berpindah halaman atau muat ulang. {shownRows.length} dari {preview.rows.length} baris cocok.{preview.omitted_columns>0 ? ` ${preview.preview_columns.length} dari ${preview.columns.length} kolom ditampilkan.`:''}{preview.truncated_cells ? ' Nilai panjang dipersingkat untuk tampilan; file hasil tetap lengkap.':''}</p>}
      {preview.preview_columns.length === 0 ? <div className="datasets-empty">Tidak ada kolom dengan tipe yang didukung untuk preview.</div> : <div className="explorer-grid-wrap" aria-busy={sorting}><div className="explorer-table-scroll" role="region" aria-label="Data preview" tabIndex={0}><UniverseTable style={{ width: `max(100%, ${widths.reduce((sum, width) => sum + width, 0)}px)` }}><colgroup>{preview.preview_columns.map((column, index) => <col key={`${column.name}-${index}`} style={{ width: widths[index] }} />)}</colgroup><thead><tr>{preview.preview_columns.map((column, index) => <th key={`${column.name}-${index}`} scope="col" aria-sort={sort?.column === column.name ? (sort.direction === 'asc' ? 'ascending' : 'descending') : undefined}>{readOnly ? <span className="explorer-header-name">{column.name}</span>:<button type="button" className="explorer-sort-button" title={`Urutkan ${column.name}`} aria-label={`Urutkan ${column.name}${sort?.column === column.name ? (sort.direction === 'asc' ? ', saat ini naik' : ', saat ini turun') : ''}`} onClick={() => { setBusy(true); setSorting(true); setError(''); setPage(1); setSort(previous => ({ column: column.name, direction: previous?.column === column.name && previous.direction === 'asc' ? 'desc' : 'asc' })); }}><span className="explorer-header-name">{column.name}</span><span className="explorer-sort-indicator" aria-hidden="true">{sort?.column === column.name ? (sort.direction === 'asc' ? '↑' : '↓') : '↕'}</span></button>}<small>{column.type}</small>{<button type="button" className={`explorer-column-filter-button${activeFilters[column.name] ? ' is-active' : ''}`} aria-haspopup="dialog" onClick={event => setOpenFilter({ column: column.name, trigger: event.currentTarget })}>{activeFilters[column.name] ? 'Filter aktif' : '+ Filter'}</button>}<span className="explorer-resize" role="separator" tabIndex={0} aria-label={`Ubah lebar kolom ${column.name}`} aria-orientation="vertical" aria-valuemin={72} aria-valuemax={800} aria-valuenow={widths[index]} onPointerDown={event => { event.preventDefault(); event.currentTarget.setPointerCapture(event.pointerId); resizeRef.current = { pointerId: event.pointerId, key: column.name, startX: event.clientX, startWidth: event.currentTarget.parentElement?.getBoundingClientRect().width ?? widths[index] }; }} onPointerMove={event => { const resize = resizeRef.current; if (resize && resize.pointerId === event.pointerId) setWidth(resize.key, resize.startWidth + event.clientX - resize.startX); }} onPointerUp={() => { resizeRef.current = null; }} onPointerCancel={() => { resizeRef.current = null; }} onKeyDown={event => { if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') { event.preventDefault(); setWidth(column.name, (event.currentTarget.parentElement?.getBoundingClientRect().width ?? widths[index]) + (event.key === 'ArrowRight' ? 16 : -16)); } }} /></th>)}</tr></thead><tbody>{shownRows.map((row, index) => <tr key={index}>{row.map((value, columnIndex) => <td key={columnIndex} title={value ?? 'NULL'}>{value === null ? <em>NULL</em> : value}</td>)}</tr>)}</tbody></UniverseTable>{!shownRows.length && <div className="datasets-empty">{preview.rows.length ? "Tidak ada baris yang cocok dengan filter." : "Tabel atau view tidak memiliki baris."}</div>}</div>{sorting && <div className="explorer-grid-loading" role="status"><span className="explorer-grid-spinner" aria-hidden="true" /> Mengurutkan data…</div>}</div>}
    </>}
    {id && tab === 'data' && <UniverseTabs className="explorer-pagination" aria-label="Halaman data"><button type="button" disabled={busy || page <= 1} onClick={() => { setBusy(true); setPreview(null); setError(''); setPage(value => value - 1); }}>← Sebelumnya</button><span>Halaman {page}</span><button type="button" disabled={busy || !preview?.has_more} onClick={() => { setBusy(true); setPreview(null); setError(''); setPage(value => value + 1); }}>Berikutnya →</button></UniverseTabs>}
    </div>
  </section>;
}
