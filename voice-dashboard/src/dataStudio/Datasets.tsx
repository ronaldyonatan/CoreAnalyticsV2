import { sqlQueryError } from './sqlQueryError';
import { studioMember } from '../marketing/organizationTransport';
import { useQuality, type OpenForensics } from './DatasetQuality';
import DataHealthCenter, { HealthGuide, HealthCell, healthLabels, healthStates, useHealthChecks } from './DataHealthCenter';
import {healthEnabled, healthRows} from './dataHealth';
import {useMemo} from 'react';
import { useStudioRuns } from './StudioRunStatus';
import { typesenseDatasetError } from './typesenseDatasetErrors';
import { activeRun, currentRun, trackStudioRun } from './studioRunState';
import OwnershipGrid from './OwnershipGrid';
import { Avatar } from './OwnershipPicker';
import NativeObjectSharing from './NativeObjectSharing';
import { NativeDatasetArchiveButton } from './NativeDatasetSettings';
import './ownership-all-modules.css';
import { UniverseHeader, UniverseToolbar, UniverseInspector } from '../design-system/components/universe';
import { UniverseDatabaseMark, UniverseDatabaseSourceIcon } from '../design-system/components/universe/UniverseDatabaseMark';
import './dataset-overview.css';
import './datasets-compact.css';
import './datasets-detail-layout-fix.css';
import { loadDatasetCatalog, loadArchivedNativeDatasets, datasetSource, datasetKind, isQueryDataset, isDatasetSnapshot, isNativeDataset, isNativeStoredDataset, nativeStoredTrial, nativeStoredUrl, isNativePipelineOutput, nativeConnectionsBase, nativeConnectionsTrial, nativeProviderTrial, DATASET_KIND_INFO } from './datasetCatalog';
import type { DatasetKind } from './datasetCatalog';
import type { CatalogDataset as Dataset } from './datasetCatalog';
import { useCallback, useEffect, useRef, useState } from 'react';
import { readNavigation, writeNavigation } from '../navigationSession';
import SearchPicker from './SearchPicker';
import Scheduler from './Scheduler';
import type { ScheduleTarget } from './Scheduler';
import { nativeSchedulerTrial } from './schedulerClient';
import { pipelineApi, pipelineUuid } from './pipelineMetadata';
import './datasets-scheduler.css';
import SchedulerClockMenu, {useScheduleIndex} from './SchedulerClockMenu';
import CompactCatalogFilters from './CompactCatalogFilters';
import './datasets-ownership-compact.css';
import './datasets-inspector-mark.css';
import './datasets-query-editor.css';
import SqlQueryWorkbench from './SqlQueryWorkbench';
import type { SqlRelation } from './sqlCompletionScope';
import DatasetDetails from './DatasetDetails';

type Connection = { sql_query_enabled?: boolean; connection_id: string; connection_name: string; database_name: string; is_active: boolean; connector_type?: string; connection_type?: string; provider?: "native"; effective_role?: string };
type Source = { schema: string; name: string; type: string };
type IngestJob = {dataset_id:string;run_id:string;status:string;created_at?:string|null;started_at?:string|null;finished_at?:string|null};
type Mode = 'DIRECT' | 'STORED';
const BASE = '/voice-api/api/studio/datasets';
function nativeStoredRefreshActive(item: Dataset) {
  return item.refresh_status === 'QUEUED' || item.refresh_status === 'RUNNING';
}
const DEV_QUERY_PROBE_CONNECTION = '4a8e1bd8-41fb-47ff-b1e9-310ca46a83b3';
function csrf() { const item = document.cookie.split('; ').find(value => value.startsWith('core_csrf=')); return item ? decodeURIComponent(item.slice(10)) : ''; }
function datasetErrorMessage(error: string) {
  if (error === 'STORAGE_QUOTA') return 'Kuota penyimpanan organisasi penuh. Data sebelumnya tetap tersedia. Hubungi admin untuk menambah kuota.';
  const queryError = sqlQueryError(error);
  if (queryError) return queryError;
  const typesenseError = typesenseDatasetError(error);
  if (typesenseError) return typesenseError;
  return error === 'QUERY_SCRIPT_PREVIEW_FAILED' ? 'Preview query gagal. Periksa query dan koneksi sumber; perubahan yang dilakukan skrip mungkin sudah diterapkan.' : `Permintaan tidak dapat diselesaikan: ${error}.`;
}
async function api(url: string, signal?: AbortSignal, body?: unknown) {
  const response = await fetch(url, { method: body ? 'POST' : 'GET', credentials: 'include', cache: 'no-store', signal, headers: body ? { 'Content-Type': 'application/json', 'X-CSRF-Token': csrf() } : {}, body: body ? JSON.stringify(body) : undefined });
  const result = await response.json().catch(() => ({}));
  if (!response.ok || result.success === false) {
    let code = result.code || `HTTP_${response.status}`;
    if (url === `${BASE}/query-dev-probe` && result.diagnostic && typeof result.diagnostic === 'object') {
      const {stage, error_type, sqlstate, native_error, location} = result.diagnostic;
      const details = [stage, error_type, sqlstate].filter(value => typeof value === 'string' && /^[A-Za-z0-9_]{1,32}$/.test(value));
      if (typeof native_error === 'number' && Number.isInteger(native_error)) details.push(String(native_error));
      if (typeof location === 'string' && /^[A-Za-z_][A-Za-z0-9_]{0,60}:\d{1,6}$/.test(location)) details.push(location);
      if (details.length) code += `; ${details.join(' / ')}`;
    }
    throw new Error(code);
  }
  return result.data;
}
const supportsSavedDatasets = (row: Connection) => !['azure_sql','mysql','mariadb','redshift'].includes((row.connector_type || row.connection_type || '').toLowerCase());
async function loadDatasetConnections(signal: AbortSignal): Promise<Connection[]> {
  if (nativeProviderTrial) {
    const rows:Connection[] = await api(nativeConnectionsBase, signal);
    if (!Array.isArray(rows)) throw Error('DATASET_METADATA_UNAVAILABLE');
    return rows.filter(row => supportsSavedDatasets(row) && row.is_active && (row.effective_role === 'OWNER' || row.effective_role === 'ADMIN'))
      .map(row => ({ ...row, provider: 'native' }));
  }
  const [legacy, native] = await Promise.allSettled([
    api('/voice-api/api/studio/connections', signal),
    nativeConnectionsTrial ? api(nativeConnectionsBase, signal) : Promise.resolve([]),
  ]);
  for (const result of [legacy, native]) {
    if (result.status === 'rejected' && /AUTH_REQUIRED|DATA_STUDIO_FORBIDDEN/.test(String(result.reason))) {
      throw result.reason;
    }
  }
  if (legacy.status === 'rejected' && (native.status === 'rejected' || !nativeConnectionsTrial)) {
    throw legacy.reason;
  }
  const legacyRows = legacy.status === 'fulfilled' ? legacy.value : null;
  const rows: Connection[] = Array.isArray(legacyRows) ? legacyRows : (Array.isArray(legacyRows?.data) ? legacyRows.data : []);
  const active = new Map(rows.filter(row => row.is_active).map(row => [row.connection_id, row]));
  if (native.status === 'fulfilled' && Array.isArray(native.value)) {
    for (const row of native.value as Connection[]) {
      if (supportsSavedDatasets(row) && row.is_active && (row.effective_role === 'OWNER' || row.effective_role === 'ADMIN')) {
        active.set(row.connection_id, { ...row, provider: 'native' });
      }
    }
  }
  return [...active.values()];
}

function datasetSourcesUrl(connectionId: string, native: boolean, query: string, offset: number, dataset = '') {
  const params = new URLSearchParams({q: query, offset: String(offset)});
  if (native && dataset) params.set('dataset',dataset);
  if (!native) params.set('limit', '50');
  const id = encodeURIComponent(connectionId);
  return `${native ? `${nativeConnectionsBase}/${id}/sources` : `${BASE}/sources/${id}`}?${params}`;
}

// Use distinct icon silhouettes; colors inherit existing theme tokens with fallbacks.
const kindAppearance: Record<DatasetKind, { color: string; background: string }> = {
  direct: { color: 'var(--studio-info, var(--color-info, #35b8e6))', background: 'color-mix(in srgb, var(--studio-info, var(--color-info, #35b8e6)) 12%, transparent)' },
  stored: { color: 'var(--studio-success, var(--color-success, #44b8a0))', background: 'color-mix(in srgb, var(--studio-success, var(--color-success, #44b8a0)) 12%, transparent)' },
  etl: { color: 'var(--studio-accent, var(--color-accent, #a995ef))', background: 'color-mix(in srgb, var(--studio-accent, var(--color-accent, #a995ef)) 12%, transparent)' },
};
function DatasetKindIcon({ kind }: { kind: DatasetKind }) {
  const props = { width: 21, height: 21, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 1.8, strokeLinecap: 'round' as const, strokeLinejoin: 'round' as const, 'aria-hidden': true as const };
  if (kind === 'direct') return <svg {...props}><ellipse cx="12" cy="5" rx="8" ry="3"/><path d="M4 5v14c0 1.7 3.6 3 8 3s8-1.3 8-3V5M4 12c0 1.7 3.6 3 8 3s8-1.3 8-3"/><path d="M16 10l3-3m-3 0h3v3"/></svg>;
  if (kind === 'stored') return <svg {...props}><rect x="3" y="5" width="18" height="14" rx="3"/><path d="M3 13h18M7 16h.01M11 16h.01M8 8h8"/></svg>;
  return <svg {...props}><rect x="2" y="3" width="7" height="6" rx="1.5"/><rect x="15" y="3" width="7" height="6" rx="1.5"/><rect x="8.5" y="16" width="7" height="6" rx="1.5"/><path d="M5.5 9v3h6.5v4M18.5 9v3H12"/></svg>;
}

function DatasetKindMark({ dataset }: { dataset: Dataset }) {
  const kind = datasetKind(dataset);
  const info = DATASET_KIND_INFO[kind];
  const style = kindAppearance[kind];
  const connector = dataset.connector_type || dataset.connection_type || '';
  if (isQueryDataset(dataset)) return <span className="dataset-query-mark" title="Dataset dari SQL Query"><UniverseDatabaseSourceIcon type={connector}/><small>QUERY</small></span>;
  const sourceLabel = kind === 'direct' && connector ? `${connector.toUpperCase()} · ${info.tooltip}` : info.tooltip;
  return kind === 'direct' ? <UniverseDatabaseMark type={connector} title={sourceLabel}/> : <span title={sourceLabel} style={{ display: 'inline-flex', alignItems: 'center', justifyContent: 'center', width: 35, height: 35, flexShrink: 0, borderRadius: 11, color: style.color, background: style.background, border: '1px solid color-mix(in srgb, currentColor 20%, transparent)' }}><DatasetKindIcon kind={kind}/></span>;
}
function catalogRowCount(dataset: Dataset): string {
  if (datasetKind(dataset) === 'direct') return '—';
  const count = dataset.row_count;
  return typeof count === 'number' && Number.isSafeInteger(count) && count >= 0
    ? count.toLocaleString('id-ID') : '—';
}
function DatasetKindBadge({ dataset }: { dataset: Dataset }) {
  const kind = datasetKind(dataset);
  const info = DATASET_KIND_INFO[kind];
  return <span className="datasets-mode-label" title={info.tooltip} style={{ color: kindAppearance[kind].color, fontWeight: 700, whiteSpace: 'nowrap', letterSpacing: '.07em' }}>{info.label}</span>;
}

export default function Datasets({ initialHealthId,en=false,onForensics,canForensics = false, onExplore, onSchedulerDetails, onDirtyChange, userId }: { initialHealthId?:string;en?:boolean;onForensics?:OpenForensics;canForensics?: boolean; onExplore: (datasetId: string, parquet?:boolean) => void; onSchedulerDetails?:(target:ScheduleTarget)=>void; onDirtyChange?:(dirty:boolean)=>void; userId?: string }) {
  const [restored] = useState(() => initialHealthId ? undefined : readNavigation<{ datasetId?: string; detailTab?: 'overview' | 'pdp' | null; creating?: boolean }>('studio-datasets', userId));
  const restorePending = useRef(!!restored?.datasetId);
  const [connections, setConnections] = useState<Connection[]>([]);
  const [datasets, setDatasets] = useState<Dataset[]>([]);
  const ingestLive=useStudioRuns('ingest');
  const pipelineLive=useStudioRuns('pipeline');
  const ingestJobs=ingestLive.jobs.filter(job=>job.dataset_id) as IngestJob[];
  const [creating, setCreating] = useState(!!restored?.creating);
  const [query, setQuery] = useState('');
  const [typeFilter,setTypeFilter]=useState('');
  const [connectionFilter,setConnectionFilter]=useState('');
  const [ownerFilter,setOwnerFilter]=useState('');
  const [rowsFilter,setRowsFilter]=useState('');
  const [runFilter,setRunFilter]=useState('');
  const [createdFilter,setCreatedFilter]=useState('');
  const [scheduleRevision,setScheduleRevision]=useState(0);
  const {items:schedules,error:scheduleError}=useScheduleIndex(scheduleRevision, !!onSchedulerDetails);

  const [selectedDataset, setSelectedDataset] = useState<Dataset | null>(null);
  const [showArchived, setShowArchived] = useState(false);
  const [detailTab, setDetailTab] = useState<'overview' | 'pdp' | null>(restored?.detailTab === 'overview' || restored?.detailTab === 'pdp' ? restored.detailTab : null);
  const [connection, setConnection] = useState('');
  const [queryProbeAvailable, setQueryProbeAvailable] = useState(false);
  const [queryProbeStatus, setQueryProbeStatus] = useState('');
  const [queryProbeBusy, setQueryProbeBusy] = useState(false);
  const [queryFeatureAvailable, setQueryFeatureAvailable] = useState(false);
  const [sqlScriptDevAvailable, setSqlScriptDevAvailable] = useState(false);
  const [sqlScriptSaveAvailable, setSqlScriptSaveAvailable] = useState(false);
  const [sqlScriptDevStatus, setSqlScriptDevStatus] = useState('');
  const [sourceKind, setSourceKind] = useState<'table'|'query'>('table');
  const [sourceSql, setSourceSql] = useState('');
  const [sqlPreview, setSqlPreview] = useState<{columns:string[];rows:unknown[][];has_more:boolean}|null>(null);
  const [sqlKnownColumns, setSqlKnownColumns] = useState<string[]>([]);
  const [sqlSourceColumns, setSqlSourceColumns] = useState<Record<string, string[]>>({});
  const [sqlPreviewBusy, setSqlPreviewBusy] = useState(false);
  const sqlPreviewRevision = useRef(0);
  const [queryProbeResult, setQueryProbeResult] = useState<{connection: string; message: string} | null>(null);
  const [sources, setSources] = useState<Source[]>([]);
  const [sourceIndex, setSourceIndex] = useState('');
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [mode, setMode] = useState<Mode>('DIRECT');
  const [bqSelection,setBqSelection] = useState('');
  const activeConnection=connections.find(item=>item.connection_id===connection);
  const bqProject=activeConnection?.provider==='native' && (activeConnection.connector_type||activeConnection.connection_type||'').toLowerCase()==='bigquery' && !activeConnection.database_name;
  const bqDataset=bqProject?bqSelection:'';
  const choosingDataset=bqProject&&!bqDataset;
  function resetSource(dataset:string){
    setBqSelection(dataset);setSourceLoading(true);setSources([]);setSourceIndex('');
    setSourceSearch('');setSourceHasMore(false);setSourceError('');setError('');
  }
  const typesenseSource = (connections.find(item => item.connection_id === connection)?.connector_type || connections.find(item => item.connection_id === connection)?.connection_type || '').toLowerCase() === 'typesense';
  const nativeSource = connections.find(item => item.connection_id === connection)?.provider === 'native';
  const nativeSqlPreview = nativeSource && import.meta.env.VITE_STUDIO_NATIVE_SQL_QUERY_PREVIEW === 'YES_LOCAL_ONLY'
    && (connections.find(item => item.connection_id === connection)?.connector_type || connections.find(item => item.connection_id === connection)?.connection_type || '').toLowerCase() === 'sqlserver';
  function canSaveQuery(id: string) {
    if (!id || import.meta.env.VITE_STUDIO_NATIVE_SQL_QUERY_SAVE !== 'YES_LOCAL_ONLY') return false;
    const row = connections.find(item => item.connection_id === id);
    if (row?.sql_query_enabled !== undefined) return row.sql_query_enabled === true;
    // Compatibility with older single-connection APIs. Never use this fallback for a tenant.
    return studioMember() === undefined && id.toLowerCase() === String(import.meta.env.VITE_STUDIO_NATIVE_SQL_QUERY_CONNECTION_ID || '').toLowerCase();
  }
  const nativeSqlSaveAllowed = nativeSqlPreview && canSaveQuery(connection);
  const nativeStoredAllowed = nativeSource && nativeStoredTrial && !typesenseSource;
  useEffect(() => { if (typesenseSource || nativeSource) { setMode('DIRECT'); setSourceKind('table'); } }, [typesenseSource, nativeSource]);
  const [loading, setLoading] = useState(true);
  const [catalogLoaded, setCatalogLoaded] = useState(false);
  const initialCatalogLoading = loading && !catalogLoaded;
  const [sourceLoading, setSourceLoading] = useState(false);
  const [sourceError, setSourceError] = useState('');
  const [sourceAttempt, setSourceAttempt] = useState(0);
  const [sourceSearch, setSourceSearch] = useState('');
  const [sourceHasMore, setSourceHasMore] = useState(false);
  const moreController = useRef<AbortController | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [catalogNotices,setCatalogNotices]=useState<string[]>([]);
  const [catalogError, setCatalogError] = useState('');
  const [connectionError, setConnectionError] = useState('');
  const [notice, setNotice] = useState('');
  const [scheduleTarget,setScheduleTarget]=useState<ScheduleTarget|null>(null);
  useEffect(() => {
    if (!restorePending.current || !catalogLoaded) return;
    const item = datasets.find(row => row.dataset_id === restored?.datasetId);
    restorePending.current = false;
    if (item) setSelectedDataset(item); else setDetailTab(null);
  }, [catalogLoaded, datasets, restored]);
  useEffect(() => {
    if (restorePending.current) return;
    writeNavigation('studio-datasets', userId, { datasetId:selectedDataset?.dataset_id, detailTab, creating });
  }, [userId, selectedDataset, detailTab, creating]);
  useEffect(() => {
    if (!creating || !(name || description || sourceSql || connection || sourceIndex)) return;
    const warn = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = ''; };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [creating, name, description, sourceSql, connection, sourceIndex]);
  const searchSqlColumns = useCallback(async (prefix: string, signal: AbortSignal, relation?: SqlRelation) => {
    if (!connection || (!sqlScriptDevAvailable && !nativeSqlPreview) || (!prefix && !nativeSqlPreview)) return [];
    const params = new URLSearchParams({q:prefix});
    if (relation && nativeSqlPreview) { params.set('table', relation.table); if (relation.schema) params.set('schema', relation.schema); }
    const url = nativeSqlPreview ? `${nativeConnectionsBase}/${encodeURIComponent(connection)}/sql-query-column-search?${params}` : `${BASE}/query-script-dev/column-search/${encodeURIComponent(connection)}?${params}`;
    const data = await api(url, signal);
    if (!Array.isArray(data?.items)) return [];
    return data.items.filter((item: {schema?:unknown;table?:unknown;name?:unknown}) =>
      typeof item.schema === 'string' && typeof item.table === 'string' && typeof item.name === 'string'
      && (!relation || (item.table.toLocaleLowerCase() === relation.table.toLocaleLowerCase() && (!relation.schema || item.schema.toLocaleLowerCase() === relation.schema.toLocaleLowerCase())))) as {schema:string;table:string;name:string}[];
  }, [connection, sqlScriptDevAvailable, nativeSqlPreview]);
  useEffect(() => {
    setQueryFeatureAvailable(false); setSourceKind('table'); setSqlPreview(null); setSqlKnownColumns([]); setSqlSourceColumns({}); sqlPreviewRevision.current++;
    if (!creating || !connection || nativeSource) return;
    const controller = new AbortController();
    api(`${BASE}/query-feature/status?connection_id=${encodeURIComponent(connection)}`, controller.signal)
      .then(result => { if (!controller.signal.aborted) setQueryFeatureAvailable(result?.available === true); })
      .catch(() => {});
    return () => controller.abort();
  }, [creating, connection, nativeSource]);

  useEffect(() => {
    if (!creating || sourceKind !== 'query' || (!sqlScriptDevAvailable && !nativeSqlPreview) || !connection || !sourceSql.trim()) return;
    const text = sourceSql.toLocaleLowerCase();
    const targets = sources.filter(source => text.includes(source.name.toLocaleLowerCase())
      && !Object.prototype.hasOwnProperty.call(sqlSourceColumns, `${source.schema.toLocaleLowerCase()}.${source.name.toLocaleLowerCase()}`)).slice(0, 4);
    if (!targets.length) return;
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      Promise.allSettled(targets.map(async source => {
        const params = new URLSearchParams({schema:source.schema, name:source.name, type:source.type});
        const url = nativeSqlPreview ? `${nativeConnectionsBase}/${encodeURIComponent(connection)}/sql-query-columns?${params}` : `${BASE}/query-script-dev/columns/${encodeURIComponent(connection)}?${params}`;
        const data = await api(url, controller.signal);
        const columns = Array.isArray(data?.columns) ? data.columns.map((column: {name?:unknown}) => column.name).filter((name: unknown): name is string => typeof name === 'string') : [];
        return {key:`${source.schema.toLocaleLowerCase()}.${source.name.toLocaleLowerCase()}`, columns};
      })).then(results => {
        if (controller.signal.aborted) return;
        const found = results.filter((result): result is PromiseFulfilledResult<{key:string;columns:string[]}> => result.status === 'fulfilled').map(result => result.value);
        if (found.length) setSqlSourceColumns(previous => ({...previous, ...Object.fromEntries(found.map(item => [item.key, item.columns]))}));
      });
    }, 650);
    return () => { window.clearTimeout(timer); controller.abort(); };
  }, [creating, sourceKind, sqlScriptDevAvailable, nativeSqlPreview, connection, sourceSql, sources, sqlSourceColumns]);

  useEffect(() => {
    setSqlScriptDevAvailable(false); setSqlScriptSaveAvailable(false); setSqlScriptDevStatus('');
    // The backend decides which connections have the DEV editor enabled.
    // Do not hard-code the original SQL Server connection in the UI.
    if (!creating || !connection || nativeSource) return;
    setSqlScriptDevStatus('loading');
    const controller = new AbortController();
    api(`${BASE}/query-script-dev/status?connection_id=${encodeURIComponent(connection)}`, controller.signal)
      .then(result => { if (!controller.signal.aborted) { setSqlScriptDevAvailable(result?.available === true); setSqlScriptSaveAvailable(result?.save_available === true); setSqlScriptDevStatus(result?.available === true ? 'available' : 'unavailable'); } })
      .catch(() => { if (!controller.signal.aborted) setSqlScriptDevStatus('unavailable'); });
    return () => controller.abort();
  }, [creating, connection, nativeSource]);

  async function previewSql() {
    if (!connection || !sourceSql.trim() || sqlPreviewBusy) return;
    setSqlPreviewBusy(true); setError(''); setSqlPreview(null);
    const revision = ++sqlPreviewRevision.current;
    try {
      const endpoint = queryFeatureAvailable ? 'query-feature' : 'query-script-dev';
      const result = nativeSqlPreview
        ? await api(`${nativeConnectionsBase}/${encodeURIComponent(connection)}/sql-query-preview`, undefined, {query:sourceSql})
        : await api(`${BASE}/${endpoint}/preview`, undefined, {connection_id:connection, query:sourceSql});
      if (revision === sqlPreviewRevision.current) { setSqlPreview(result); setSqlKnownColumns(Array.isArray(result?.columns) ? result.columns : []); }
    } catch (err) { if (revision === sqlPreviewRevision.current) setError(err instanceof Error ? err.message : 'QUERY_PREVIEW_UNAVAILABLE'); }
    finally { setSqlPreviewBusy(false); }
  }
  useEffect(() => {
    setQueryProbeAvailable(false);
    setQueryProbeStatus('');
    if (!import.meta.env.DEV || !creating || connection.toLowerCase() !== DEV_QUERY_PROBE_CONNECTION) return;
    setQueryProbeStatus('loading');
    const controller = new AbortController();
    api(`${BASE}/query-dev-probe/status?connection_id=${encodeURIComponent(connection)}`, controller.signal)
      .then(result => {
        if (!controller.signal.aborted) {
          setQueryProbeAvailable(result?.available === true);
          setQueryProbeStatus(result?.available === true ? 'available' : result?.reason || 'unavailable');
        }
      })
      .catch(() => { if (!controller.signal.aborted) setQueryProbeStatus('backend_unavailable'); });
    return () => controller.abort();
  }, [creating, connection]);

  async function runQueryProbe() {
    if (!connection || queryProbeBusy) return;
    const selectedConnection = connection;
    setQueryProbeBusy(true);
    setQueryProbeResult(null);
    try {
      const result = await api(`${BASE}/query-dev-probe`, undefined, { connection_id: selectedConnection });
      setQueryProbeResult({ connection: selectedConnection, message: result?.status === 'QUERY_DEV_PROBE_PASSED'
        ? 'Uji akses dengan query tetap berhasil. Ini belum menguji SQL yang Anda tulis.'
        : 'Uji akses baca belum berhasil.' });
    } catch (err) {
      const code = err instanceof Error ? err.message : 'QUERY_DEV_PROBE_UNAVAILABLE';
      setQueryProbeResult({ connection: selectedConnection, message: code === 'AUTH_REQUIRED'
        ? 'Sesi login tidak tersedia atau tidak valid. Silakan login kembali, lalu ulangi uji.'
        : `Uji akses baca gagal (${code}).` });
    } finally { setQueryProbeBusy(false); }
  }
  const catalogRequest = useRef<AbortController | null>(null);
  const reload = useCallback(async () => {
    catalogRequest.current?.abort();
    const controller = new AbortController();
    catalogRequest.current = controller;
    setLoading(true);
    try {
      const [connectionsResult, datasetsResult] = await Promise.allSettled([
        loadDatasetConnections(controller.signal),
        showArchived ? loadArchivedNativeDatasets(controller.signal) : loadDatasetCatalog(controller.signal, true, { fallbackToSnapshot: true }),
      ]);
      if (controller.signal.aborted) return;
      const rows = connectionsResult.status === 'fulfilled' ? connectionsResult.value : [];
      if (connectionsResult.status === 'fulfilled') setConnections(rows);
      setConnectionError(connectionsResult.status === 'rejected'
        ? 'Daftar koneksi tidak dapat dimuat. Periksa layanan Connections dan sesi login.' : '');
      if (datasetsResult.status === 'fulfilled') {
        const typesByConnection = new Map(rows.map(item => [
          String(item.connection_id).toLowerCase(), item.connector_type || item.connection_type || '',
        ]));
        setDatasets(datasetsResult.value.items.map(item => ({
          ...item, connector_type: item.connector_type || item.connection_type ||
            typesByConnection.get(String(item.connection_id || '').toLowerCase()) || '',
        })));
        setCatalogLoaded(true);
        setCatalogNotices(datasetsResult.value.notices);
        setCatalogError('');
        return;
      }
      const code = datasetsResult.reason instanceof Error ? datasetsResult.reason.message : '';
      if (/AUTH_REQUIRED|DATA_STUDIO_FORBIDDEN/.test(code)) {
        setDatasets([]);
        setSelectedDataset(null);
        setDetailTab(null);
        setCatalogNotices([]);
        setCatalogError('Akses ke katalog dataset tidak tersedia. Periksa sesi login dan izin Data Studio.');
      } else {
        setCatalogError('Katalog dataset belum dapat diperbarui. Coba muat ulang.');
      }
    } finally {
      if (!controller.signal.aborted) setLoading(false);
    }
  }, [showArchived]);
  useEffect(() => {
    void reload();
    return () => catalogRequest.current?.abort();
  }, [reload]);
  const completedRuns=[...ingestLive.jobs,...pipelineLive.jobs].filter(job=>!activeRun(job)).map(job=>job.run_id+':'+job.status).sort().join('|');
  const priorCompletedRuns=useRef<string|null>(null);
  useEffect(()=>{
    if(!ingestLive.checkedAt&&!pipelineLive.checkedAt)return;
    if(priorCompletedRuns.current!==null&&priorCompletedRuns.current!==completedRuns)void reload();
    priorCompletedRuns.current=completedRuns;
  },[completedRuns,ingestLive.checkedAt,pipelineLive.checkedAt,reload]);
  const refreshingStored = datasets.some(item => isNativeStoredDataset(item) && nativeStoredRefreshActive(item));
  useEffect(() => {
    if (!refreshingStored || loading) return;
    const timer = window.setTimeout(() => { void reload(); }, 4000);
    return () => window.clearTimeout(timer);
  }, [refreshingStored, loading, reload]);
  useEffect(() => {
    const controller = new AbortController();
    if (!connection) return () => controller.abort();
    const timer = window.setTimeout(() => {
      api(datasetSourcesUrl(connection, nativeSource, sourceSearch, 0, bqDataset), controller.signal).then(result => { if(controller.signal.aborted)return; setSources(Array.isArray(result?.items) ? result.items : []); setSourceHasMore(result?.has_more === true); }).catch(err => { if (!controller.signal.aborted) setSourceError(err instanceof Error ? err.message : 'DATASET_SOURCE_UNAVAILABLE'); }).finally(() => { if (!controller.signal.aborted) setSourceLoading(false); });
    }, 250);
    return () => { window.clearTimeout(timer); controller.abort(); moreController.current?.abort(); };
  }, [connection, nativeSource, sourceAttempt, sourceSearch, bqDataset]);
  async function loadMoreSources() {
    if (!connection || sourceLoading || !sourceHasMore) return;
    setSourceLoading(true);
    const controller = new AbortController();
    moreController.current = controller;
    try {
      const result = await api(datasetSourcesUrl(connection, nativeSource, sourceSearch, sources.length, bqDataset), controller.signal);
      if (controller.signal.aborted) return;
      setSources(previous => [...previous, ...(Array.isArray(result?.items) ? result.items : [])]);
      setSourceHasMore(result?.has_more === true);
    } catch (err) { if (!controller.signal.aborted) setSourceError(err instanceof Error ? err.message : 'DATASET_SOURCE_UNAVAILABLE'); }
    finally { if (!controller.signal.aborted) setSourceLoading(false); if (moreController.current === controller) moreController.current = null; }
  }
  async function save(event: React.FormEvent) {
    event.preventDefault();
    const source = sourceIndex === '' ? undefined : sources[Number(sourceIndex)];
    if (!name.trim() || (sourceKind === 'table' && !source) || (sourceKind === 'query' && (!(queryFeatureAvailable || sqlScriptSaveAvailable || nativeSqlSaveAllowed) || !sourceSql.trim()))) return;
    setBusy(true); setError(''); setNotice('');
    try {
      if (nativeSource) {
        if (sourceKind === 'query' && nativeSqlSaveAllowed) {
          const created = await api(`${nativeConnectionsBase}/${encodeURIComponent(connection)}/sql-query-datasets`, undefined,
            {dataset_name:name.trim(), description:description.trim(), query:sourceSql});
          let message = 'Dataset tersimpan. Ingest masuk antrean.';
          try { await api(`${nativeStoredUrl(created.dataset_id)}/refresh`, undefined, {request_id:pipelineRequestId()}); }
          catch { message = 'Dataset tersimpan, tetapi antrean belum dapat dikonfirmasi. Jalankan Refresh data dari katalog.'; }
          await reload(); setName(''); setDescription(''); setSourceSql(''); setSourceIndex(''); setCreating(false); setNotice(message);
          return;
        }
        if (!source || sourceKind !== 'table' || (mode === 'STORED' && !nativeStoredAllowed)) throw new Error('DATASET_STORAGE_NOT_AVAILABLE');
        const kind = mode === 'STORED' ? 'stored-datasets' : 'direct-datasets';
        const created = await api(`${nativeConnectionsBase}/${encodeURIComponent(connection)}/${kind}`, undefined, {
          dataset_name: name.trim(), description: description.trim(), source,
        });
        let message = 'Dataset Direct berhasil disimpan.';
        if (mode === 'STORED') {
          try {
            await api(`${nativeStoredUrl(created.dataset_id)}/refresh`, undefined, { request_id: pipelineRequestId() });
            message = 'Dataset tersimpan. Ingest masuk antrean.';
          } catch {
            message = 'Dataset tersimpan. Antrean ingest belum dapat dikonfirmasi. Gunakan Refresh data di Overview.';
          }
        }
        await reload();
        setName(''); setDescription(''); setSourceIndex(''); setCreating(false);
        setNotice(message);
        return;
      }
      const created = sourceKind === 'query'
        ? await api(`${BASE}/${sqlScriptSaveAvailable ? 'query-script-dev' : 'query-feature'}`, undefined, {connection_id:connection, dataset_name:name.trim(), description:description.trim(), query:sourceSql})
        : await api(BASE, undefined, { connection_id: connection, dataset_name: name.trim(), description: description.trim(), source_schema: source!.schema, source_name: source!.name, source_type: source!.type, access_mode: mode });
      if (sourceKind === 'query' || mode === 'STORED') {
        try { const accepted=await api(`${BASE}/${encodeURIComponent(created.dataset_id)}/ingest`, undefined, {});if(accepted?.run_id)trackStudioRun('ingest',{...accepted,dataset_id:created.dataset_id,status:accepted.status||'QUEUED'}); }
        catch { await reload(); setCreating(false); setNotice('Dataset tersimpan, tetapi ingest belum masuk antrean. Jalankan ulang dari katalog.'); return; }
      }
      await reload(); setName(''); setDescription(''); setSourceSql(''); setSourceIndex(''); setCreating(false); setNotice(sourceKind === 'query' || mode === 'STORED' ? 'Dataset tersimpan. Job ingest telah masuk antrean; jalankan Stored Ingest Worker.' : 'Dataset Direct berhasil disimpan.');
    } catch (err) { setError(err instanceof Error ? err.message : 'DATASET_CREATE_UNAVAILABLE'); }
    finally { setBusy(false); }
  }
  function resolveScheduleTarget(item: Dataset): ScheduleTarget | null {
    if (isNativePipelineOutput(item) || isDatasetSnapshot(item)) return null;
    if (isNativeStoredDataset(item) && !nativeSchedulerTrial) return null;
    if(item.access_mode==='STORED') return {type:'STORED',id:item.dataset_id,name:item.dataset_name};
    // Multiple Parquet outputs may share a pipeline. Never schedule an output_version_id.
    if(item.access_mode==='PARQUET' && item.pipeline_id) return {type:'PIPELINE',id:item.pipeline_id,name:item.connection_name||item.dataset_name};
    return null;
  }
  function pipelineRequestId(): string {
    // Works on private HTTP intranets where crypto.randomUUID may not be exposed.
    const b = new Uint8Array(16);
    crypto.getRandomValues(b);
    b[6] = (b[6] & 15) | 64;
    b[8] = (b[8] & 63) | 128;
    const h = Array.from(b, x => x.toString(16).padStart(2, '0')).join('');
    return `${h.slice(0,8)}-${h.slice(8,12)}-${h.slice(12,16)}-${h.slice(16,20)}-${h.slice(20)}`;
  }
  async function refreshNativeStored(item: Dataset) {
    if (busy || nativeStoredRefreshActive(item)) return;
    setBusy(true);
    try {
      await api(`${nativeStoredUrl(item.dataset_id)}/refresh`, undefined, { request_id: pipelineRequestId() });
      await reload();
    } finally {
      setBusy(false);
    }
  }
  async function runNow(item: Dataset) {
    if (isNativeStoredDataset(item)) {
      setError(''); setNotice('');
      try {
        await refreshNativeStored(item);
        setNotice(`Refresh ${item.dataset_name} masuk antrean.`);
      } catch (error) {
        setError(error instanceof Error ? error.message : 'DATASET_REFRESH_UNAVAILABLE');
      }
      return;
    }
    const target=resolveScheduleTarget(item);
    if(!target || busy || activeRun(datasetJob(item)))return;
    setBusy(true);setError('');setNotice('');
    try {
      if(target.type==='STORED') {
        const job = await api(`${BASE}/${encodeURIComponent(target.id)}/ingest`,undefined,{});
        if(job?.run_id)trackStudioRun('ingest',{...job,dataset_id:target.id,status:job.status||'QUEUED'});
        const run = typeof job?.run_id === 'string' ? ` ID job: ${job.run_id}.` : '';
        setNotice(`Refresh ${item.dataset_name} masuk antrean STORED Worker.${run}`);
      } else {
        const pipelines=await pipelineApi<{pipeline_id:string;version:number}[]>('');
        const pipeline=pipelines.find(row=>row.pipeline_id.toLowerCase()===target.id.toLowerCase());
        if(!pipeline || !Number.isInteger(pipeline.version) || pipeline.version<1)throw Error('PIPELINE_NOT_READY');
        const accepted=await pipelineApi<{run_id:string;status:string}>(`/${pipelineUuid(target.id)}/runs`,{version:pipeline.version,request_id:pipelineRequestId()});
        trackStudioRun('pipeline',{...accepted,pipeline_id:target.id,version:pipeline.version});
        setNotice(`Pipeline ${target.name} v${pipeline.version} masuk antrean. Semua output ETL diperbarui bersama.`);
      }
    } catch(err) {setError(err instanceof Error ? err.message:'JOB_SUBMIT_FAILED');}
    finally {setBusy(false);}
  }
  function datasetJob(item:Dataset){return item.access_mode==='PARQUET'&&item.pipeline_id?currentRun(pipelineLive.jobs,'pipeline',item.pipeline_id):item.access_mode==='STORED'?currentRun(ingestLive.jobs,'ingest',item.dataset_id):undefined;}
  const currentDataset = datasets.find(item => item.dataset_id === selectedDataset?.dataset_id) ?? selectedDataset;
  const lastIngestByDataset=new Map<string,IngestJob>();
  ingestJobs.slice().sort((a,b)=>String(b.created_at||'').localeCompare(String(a.created_at||''))).forEach(job=>{const key=job.dataset_id.toLowerCase();if(!lastIngestByDataset.has(key))lastIngestByDataset.set(key,job);});
  const showHealth=healthEnabled && !showArchived && !creating && !detailTab;
  const [healthId,setHealthId]=useState<string|null>(initialHealthId?.toLowerCase()??null);
  const [healthFilter,setHealthFilter]=useState('');
  const quality=useQuality(showHealth,scheduleRevision);
  const checks=useHealthChecks(showHealth && canForensics,scheduleRevision);
  useEffect(()=>{
    if(!showHealth)return;
    const timer=window.setInterval(()=>{if(!document.hidden){setScheduleRevision(v=>v+1);void reload()}},60000);
    return ()=>clearInterval(timer);
  },[showHealth,reload]);
  function refreshCatalog(){
    setScheduleRevision(v=>v+1);
    ingestLive.refresh();
    pipelineLive.refresh();
    void reload();
  }
  const health=useMemo(()=>{
    if(!showHealth)return;
    const source={items:datasets,checked:Date.now(),forensic:checks,quality,
      ingest:ingestLive.error||!ingestLive.checkedAt?undefined:ingestLive.jobs,
      pipelines:pipelineLive.error||!pipelineLive.checkedAt?undefined:pipelineLive.jobs,
      schedules:onSchedulerDetails&&!scheduleError?schedules:undefined};
    return {source,rows:new Map(healthRows(source,en).map(row=>[row.id,row]))};
  },[showHealth,datasets,en,checks,quality,ingestLive.jobs,ingestLive.checkedAt,ingestLive.error,
    pipelineLive.jobs,pipelineLive.error,pipelineLive.checkedAt,schedules,scheduleError,onSchedulerDetails]);
  const filtered = datasets.filter(item => {
    if(![item.dataset_name,item.connection_name,item.source_schema,item.source_name].some(v=>String(v??'').toLowerCase().includes(query.trim().toLowerCase())))return false;
    if(health && healthFilter && health.rows.get(item.dataset_id.toLowerCase())?.status!==healthFilter)return false;
    if(typeFilter && datasetKind(item)!==typeFilter)return false;
    if(connectionFilter && item.connection_name!==connectionFilter)return false;
    if(ownerFilter && item.owner_name!==ownerFilter)return false;
    const count=item.row_count;
    if(rowsFilter==='available' && !(typeof count==='number'&&count>=0))return false;
    if(rowsFilter==='100k' && !(typeof count==='number'&&count>=100000))return false;
    if(rowsFilter==='1m' && !(typeof count==='number'&&count>=1000000))return false;
    if(runFilter && (runFilter==='ever')!==Boolean(item.run_id))return false;
    const cutoff=createdFilter==='7d'?7:createdFilter==='30d'?30:0;
    if(cutoff && (!item.created_at||new Date(item.created_at).getTime()<Date.now()-cutoff*86400000))return false;
    return true;
  });
  const filterOptions=[
    ...(health?[{id:'health',label:'Health Status',value:healthFilter,onChange:setHealthFilter,
      options:healthStates.map(value=>({value,label:healthLabels(en).status[value]}))}]:[]),
    {id:'type',label:'Tipe',value:typeFilter,onChange:setTypeFilter,options:[{value:'direct',label:'DIRECT'},{value:'stored',label:'STORED'},{value:'etl',label:'ETL'}]},
    {id:'connection',label:'Koneksi',value:connectionFilter,onChange:setConnectionFilter,options:Array.from(new Set(datasets.map(d=>d.connection_name).filter(Boolean))).sort().map(v=>({value:v,label:v}))},
    {id:'owner',label:'Owner',value:ownerFilter,onChange:setOwnerFilter,options:Array.from(new Set(datasets.map(d=>d.owner_name).filter((v):v is string=>Boolean(v)))).sort().map(v=>({value:v,label:v}))},
    {id:'rows',label:'Rows',value:rowsFilter,onChange:setRowsFilter,options:[{value:'available',label:'Ada row count'},{value:'100k',label:'≥ 100.000'},{value:'1m',label:'≥ 1.000.000'}]},
    {id:'run',label:'Last run',value:runFilter,onChange:setRunFilter,options:[{value:'ever',label:'Pernah run'},{value:'never',label:'Never run'}]},
    {id:'created',label:'Created date',value:createdFilter,onChange:setCreatedFilter,options:[{value:'7d',label:'7 hari terakhir'},{value:'30d',label:'30 hari terakhir'}]},
  ];
  async function nativeDatasetChanged(datasetId: string, action: 'UPDATE' | 'ARCHIVE' | 'RESTORE') {
    if (action !== 'UPDATE') {
      setDatasets(items => items.filter(item => item.dataset_id !== datasetId));
      setDetailTab(null);
      setSelectedDataset(item => item?.dataset_id === datasetId ? null : item);
      setNotice(action === 'ARCHIVE' ? 'Dataset dipindahkan ke arsip.' : 'Dataset dipulihkan ke katalog.');
    }
    await reload();
  }
  if (detailTab && currentDataset) return <DatasetDetails en={en} canSaveQuery={canSaveQuery(currentDataset.connection_id)} canForensics={canForensics} canSchedule={!!onSchedulerDetails}
    key={currentDataset.dataset_id} dataset={currentDataset} initialTab={detailTab} userId={userId} onDirtyChange={onDirtyChange}
    onBack={() => { setDetailTab(null); onDirtyChange?.(false); }}
    onRefreshStored={isNativeStoredDataset(currentDataset) ? () => refreshNativeStored(currentDataset) : undefined}
    refreshBusy={busy}
    onNativeChanged={action => nativeDatasetChanged(currentDataset.dataset_id, action)}
    onArchived={async () => { await reload(); setDetailTab(null); setSelectedDataset(null); setNotice('Dataset dihapus dari daftar. Data sumber tetap tersedia.'); }}
    onStorageDeleted={async () => { await reload(); setDetailTab(null); setSelectedDataset(null); setNotice('Storage Parquet target berhasil dihapus. Definisi dataset tetap tersedia.'); }}
  />;
  return <section className={`datasets-page${creating ? ' datasets-page-create' : ' datasets-page-catalog'}`} aria-labelledby="datasets-title">
    {healthId && !loading && !catalogError && !health?.rows.has(healthId) && <p role="alert" className="datasets-message">
      {en?'Data Health is unavailable for this dataset. Check access or refresh the catalog.':'Data Health untuk dataset ini tidak tersedia. Periksa akses atau muat ulang katalog.'}
    </p>}
    {healthId!==null && health && (!healthId || health.rows.has(healthId)) && <DataHealthCenter initialId={healthId} rows={health.rows} source={health.source} en={en}
      close={()=>setHealthId(null)} refresh={refreshCatalog} loading={loading}
      onScheduler={onSchedulerDetails} onForensics={onForensics}/>}
    {creating && <UniverseHeader className="datasets-catalog-heading datasets-create-header datasets-create-command-heading">
      <div className="datasets-catalog-identity"><h1 id="datasets-title">Datasets <span className="datasets-count">CREATE</span></h1><span className="datasets-catalog-hint">Katalog sumber data / Dataset baru</span></div>
      <div className="datasets-catalog-actions"><button type="button" className="datasets-action datasets-create-back" onClick={() => { setCreating(false); setSelectedDataset(null); setError(''); setNotice(''); }}>← Kembali ke katalog</button></div>
    </UniverseHeader>}
    {error && <p className="datasets-message" role="alert">{datasetErrorMessage(error)}</p>}
    {creating && connectionError && <p className="datasets-message" role="alert">{connectionError}</p>}
    {creating && catalogError && <p className="datasets-message" role="status">{catalogError} Pilihan koneksi tetap dapat dilihat jika layanan Connections tersedia.</p>}
    {!creating && catalogNotices.map(notice=><p key={notice} className="datasets-message" role="status">{notice}</p>)}
    {notice && <p className="datasets-message" role="status">{notice}</p>}
    {!creating ? <div className="datasets-catalog">
      <UniverseToolbar className="datasets-catalog-heading datasets-catalog-heading-compact">
        <div className="datasets-catalog-identity"><h1 id="datasets-title">{showArchived ? 'Arsip dataset' : 'Datasets'} <span className="datasets-count">{initialCatalogLoading ? '—' : datasets.length}</span></h1></div>

        <div className="datasets-catalog-actions">
          {showHealth&&<HealthGuide en={en} showAll={()=>setHealthId('')}/>}
          <button type="button" className="universe-refresh-icon datasets-action datasets-catalog-refresh" disabled={loading || busy} onClick={() => { setError(''); if(showHealth){refreshCatalog();return;} void reload().catch(err => setError(err instanceof Error ? err.message : 'DATASET_METADATA_UNAVAILABLE')); }} aria-label="Muat ulang" data-tooltip="Muat ulang">↻</button>
          {nativeConnectionsTrial && <button type="button" className="datasets-action" aria-pressed={showArchived} onClick={() => {
            catalogRequest.current?.abort();
            setDatasets([]); setSelectedDataset(null); setCatalogError(''); setCatalogNotices([]); setError(''); setNotice('');
            setHealthFilter(''); setHealthId(null); setQuery(''); setTypeFilter(''); setConnectionFilter(''); setOwnerFilter(''); setRowsFilter(''); setRunFilter(''); setCreatedFilter('');
            setCatalogLoaded(false); setLoading(true); setShowArchived(value => !value);
          }}>{showArchived ? '← Katalog dataset' : 'Arsip'}</button>}
          {!showArchived && <button type="button" className="datasets-action datasets-catalog-create" onClick={() => { setCreating(true); setSelectedDataset(null); setError(''); setNotice(''); }}>+ <span>Dataset baru</span></button>}
        </div>
      </UniverseToolbar>
      <CompactCatalogFilters query={query} onQuery={setQuery} placeholder="Cari dataset, koneksi, atau tabel…" filters={filterOptions}/>
      {catalogError && <p className="datasets-message" role="alert">{catalogError}{datasets.length > 0 && ' Daftar terakhir masih ditampilkan.'}</p>}
      {initialCatalogLoading ? <div className="studio-loading" role="status" aria-live="polite"><span className="studio-loading-spinner" aria-hidden="true" /><strong>Memuat dataset…</strong><span>Mengambil katalog dataset dan daftar koneksi.</span></div> : catalogError && !datasets.length ? null : !datasets.length && showArchived ? <div className="datasets-empty">Arsip dataset kosong.</div> : !datasets.length ? <div className="datasets-empty"><strong>Belum ada dataset</strong><p>Buat dataset pertama dari koneksi yang sudah tersedia.</p><button type="button" className="datasets-action" onClick={() => setCreating(true)}>+ Create dataset</button></div> : !filtered.length ? <div className="datasets-empty">Tidak ada dataset yang cocok dengan pencarian.</div> : <div className="datasets-catalog-grid"><ul className="datasets-catalog-list">{filtered.map(item => {
        const action=resolveScheduleTarget(item);
        const nativeStored = isNativeStoredDataset(item);
        const row=health?.rows.get(item.dataset_id.toLowerCase());
        return <li key={item.dataset_id} className="datasets-row-shell">
          <button type="button" className={`datasets-catalog-row${selectedDataset?.dataset_id === item.dataset_id ? ' is-selected' : ''}`} onClick={() => setSelectedDataset(item)} onDoubleClick={() => { setSelectedDataset(item); setDetailTab('overview'); }} aria-pressed={selectedDataset?.dataset_id === item.dataset_id}>
            <DatasetKindMark dataset={item}/>
            <span className="datasets-catalog-name"><strong>{item.dataset_name}</strong><small>{datasetSource(item)}{isDatasetSnapshot(item) ? ' · Snapshot' : ''}</small></span>
            <span className="ca-catalog-metadata"><small>Rows</small><strong>{catalogRowCount(item)}</strong></span>
            <span className="ca-catalog-metadata"><small>Dibuat pada</small><strong>{item.created_at ? new Date(item.created_at).toLocaleDateString('id-ID') : '—'}</strong></span>
            <DatasetKindBadge dataset={item}/>
          </button>
          {row && <HealthCell row={row} en={en} open={()=>setHealthId(row.id)}/>}
          <div className="studio-ownership-dataset">{(isNativeDataset(item) || isNativeStoredDataset(item)) && !showArchived ? <NativeObjectSharing key={item.dataset_id} kind="DATASET" id={item.dataset_id} compact objectName={item.dataset_name} onTransferred={()=>void reload()} fallbackOwner={item.owner_name} metadataOnly={isNativeStoredDataset(item)}/> : isNativePipelineOutput(item) && item.owner_name && !showArchived ? <span className="ownership-stack" title={`Inherited pipeline owner: ${item.owner_name}. Output sharing not available yet.`}><Avatar id={item.pipeline_id || item.dataset_id} name={item.owner_name}/></span> : isNativePipelineOutput(item) || isNativeStoredDataset(item) || isDatasetSnapshot(item) || showArchived ? <span className="native-access-unavailable" title="Ownership / sharing management unavailable for this dataset type">{item.owner_name ? item.owner_name.split(/\s+/).filter(Boolean).slice(0,2).map(v=>v[0].toUpperCase()).join('') : '—'}</span> : item.access_mode === 'PARQUET' ? (item.pipeline_id ? <OwnershipGrid objectType="PIPELINE" objectId={item.pipeline_id}/> : <span title="Pipeline ID belum tersedia">—</span>) : !isNativeDataset(item) && !isNativeStoredDataset(item) && !isDatasetSnapshot(item) && <OwnershipGrid objectType="DATASET" objectId={item.dataset_id} fallbackOwner={item.owner_name}/>}</div><div className="datasets-row-actions">{action && <SchedulerClockMenu canSchedule={!!onSchedulerDetails} target={action} schedule={schedules.find(s=>s.target_type===action.type&&s.target_id.toLowerCase()===action.id.toLowerCase()&&(!nativeStored || s.provider==='native'))} lastRun={nativeStored ? item.last_ingested_at : item.access_mode==='STORED'?(()=>{const job=lastIngestByDataset.get(item.dataset_id.toLowerCase());return job?(job.started_at||job.finished_at||job.created_at||null):(item.run_id?'completed':null);})():(item.run_id?'completed':null)} disabled={busy} runDisabled={nativeStored ? nativeStoredRefreshActive(item) : activeRun(datasetJob(item))} statusUnavailable={!nativeStored && !!(action.type==='PIPELINE'?pipelineLive.error:ingestLive.error)} onRun={()=>runNow(item)} onSchedule={()=>setScheduleTarget(action)} onDetails={()=>onSchedulerDetails?.(action)} onChange={()=>setScheduleRevision(v=>v+1)}/>}</div>
        </li>;
      })}</ul><UniverseInspector className="datasets-detail">{currentDataset ? <><div className="ca-dataset-detail-header"><div className="ca-dataset-detail-actions"><span className="datasets-eyebrow">DATASET DETAILS</span><button type="button" className="datasets-action datasets-open-explorer" onClick={() => setDetailTab('overview')}>Buka dataset</button>{onSchedulerDetails && <button type="button" className="datasets-action" disabled={!resolveScheduleTarget(currentDataset)} title={!resolveScheduleTarget(currentDataset) ? 'Schedule tersedia untuk dataset STORED atau pipeline.' : undefined} onClick={()=>{const t=resolveScheduleTarget(currentDataset);if(t)onSchedulerDetails?.(t);}}>◷ Schedule</button>}{currentDataset.effective_role === 'OWNER' &&
      (isNativeDataset(currentDataset) || isNativeStoredDataset(currentDataset) || isNativePipelineOutput(currentDataset)) &&
      <NativeDatasetArchiveButton key={currentDataset.dataset_id} datasetId={currentDataset.dataset_id}
        name={currentDataset.dataset_name} archived={Boolean(currentDataset.archived)} pipelineOutput={isNativePipelineOutput(currentDataset)}
        onChanged={action => nativeDatasetChanged(currentDataset.dataset_id, action)}/>}</div></div><div className="ca-dataset-detail-body"><div className="deck-inspector-kicker">DATA INTELLIGENCE / INSPECTOR</div><div className="deck-inspector-title dataset-inspector-with-mark"><div className="dataset-inspector-name"><h2>{currentDataset.dataset_name}</h2><small>{currentDataset.connection_name || 'Data Studio'} · {DATASET_KIND_INFO[datasetKind(currentDataset)].label}</small></div><div className="dataset-inspector-mark" aria-hidden="true"><DatasetKindMark dataset={currentDataset}/></div></div><div className="deck-metrics"><div className="deck-metric"><span>ROWS</span><strong>{catalogRowCount(currentDataset)}</strong></div><div className="deck-metric"><span>DATA MODE</span><strong className="deck-status">{currentDataset.access_mode === 'PARQUET' ? 'ETL OUTPUT' : currentDataset.access_mode}</strong></div><div className="deck-metric"><span>STORAGE STATUS</span><strong className="deck-status">{currentDataset.storage_status || '—'}</strong></div><div className="deck-metric"><span>CONNECTION</span><strong style={{fontSize: '13px'}}>{currentDataset.connection_name || '—'}</strong></div></div><div className="deck-inspector-section">TECHNICAL DETAILS</div><dl><dt>{currentDataset.access_mode==='PARQUET' ? 'Pipeline':'Connection'}</dt><dd>{currentDataset.connection_name}</dd><dt>Source</dt><dd>{isQueryDataset(currentDataset) ? 'SQL Query' : currentDataset.access_mode==='PARQUET' ? currentDataset.source_name:`${currentDataset.source_schema}.${currentDataset.source_name}`}</dd><dt>Jenis dataset</dt><dd>{DATASET_KIND_INFO[datasetKind(currentDataset)].label} · {DATASET_KIND_INFO[datasetKind(currentDataset)].detail}</dd><dt>Access mode</dt><dd>{currentDataset.access_mode === 'DIRECT' ? 'Direct access' : currentDataset.access_mode}</dd><dt>Status</dt><dd>{currentDataset.storage_status}</dd>{currentDataset.access_mode === 'STORED' && currentDataset.refresh_status && <><dt>Refresh terakhir</dt><dd>{currentDataset.refresh_status}</dd></>}<dt>Owner</dt><dd>{currentDataset.owner_name || 'Belum tersedia'}</dd><dt>Cards</dt><dd>Belum tersedia</dd><dt>Tags</dt><dd>Belum tersedia</dd>{currentDataset.run_id && <><dt>Run ID</dt><dd className="ca-id">{currentDataset.run_id}</dd></>}{datasetKind(currentDataset) !== 'direct' && catalogRowCount(currentDataset) !== '—' && <><dt>Jumlah baris</dt><dd>{catalogRowCount(currentDataset)}</dd></>}</dl></div></> : <div className="deck-empty"><span className="deck-empty-symbol" aria-hidden="true">◎</span><span className="deck-inspector-kicker">DATA INTELLIGENCE</span><h2>Explore your data</h2><p>Pilih dataset di sebelah kiri untuk melihat metrik, koneksi, status, dan tindakan yang tersedia.</p></div>}</UniverseInspector></div>}
    </div> : <form onSubmit={save} className="datasets-layout datasets-create-layout">
      <div className="datasets-main datasets-create-main">
        <section className="datasets-create-step datasets-create-step-source" aria-labelledby="ds52-source">
          <div className="datasets-create-step-header"><span className="datasets-create-step-number">01</span><div><h2 id="ds52-source">Source</h2><p>{sourceKind === 'query' ? 'Pilih koneksi dan tulis query untuk membentuk dataset.' : typesenseSource ? 'Pilih koneksi Typesense dan collection yang tersedia.' : 'Pilih koneksi aktif dan tabel atau view yang tersedia.'}</p></div></div>
          <div className="datasets-fields-grid datasets-create-fields">
            <SearchPicker label="Connection" placeholder={loading ? 'Memuat koneksi…' : 'Cari koneksi aktif'} value={connection} options={connections.map(item => ({ value: item.connection_id, label: `${item.connection_name} · ${item.database_name || 'Project'}` }))} onSelect={value => { setConnection(value); setBqSelection(''); setSourceLoading(Boolean(value)); setSources([]); setSourceIndex(''); setSourceSearch(''); setSourceHasMore(false); setSourceError(''); setError(''); }} disabled={loading} />
            {sourceKind==='table' && choosingDataset && <SearchPicker key={'dataset-'+connection} label="BigQuery Dataset" placeholder="Cari dataset di proyek ini" value=""
              options={sources.filter(item=>item.type==='DATASET').map(item=>({value:item.name,label:item.name}))}
              onSelect={resetSource} onSearch={value=>{if(value!==sourceSearch){resetSource('');setSourceSearch(value)}}}
              disabled={!!sourceError} loading={sourceLoading} hasMore={sourceHasMore} onMore={()=>void loadMoreSources()}/>}
            {sourceKind==='table' && bqDataset && <button type="button" className="datasets-action" onClick={()=>resetSource('')}>{bqDataset} · Ganti dataset</button>}
            {sourceKind === 'table' && !choosingDataset && <SearchPicker key={connection+bqDataset} label={typesenseSource ? 'Collection' : 'Tabel atau view'} placeholder={!connection ? 'Pilih koneksi terlebih dahulu' : typesenseSource ? 'Cari collection Typesense' : 'Cari schema, tabel, atau view'} value={sourceIndex} options={sources.map((item, index) => ({ value: String(index), label: typesenseSource ? item.name : `${item.schema}.${item.name}`, detail: typesenseSource ? 'Collection' : item.type === 'VIEW' ? 'View' : 'Table' }))} onSelect={setSourceIndex} onSearch={value => { if (value !== sourceSearch) { setSourceSearch(value); setSourceIndex(''); setSources([]); setSourceHasMore(false); setSourceError(''); setSourceLoading(true); } }} disabled={!connection || !!sourceError} loading={sourceLoading} hasMore={sourceHasMore} onMore={() => void loadMoreSources()} />}
          </div>
          {(nativeSqlPreview || (!nativeSource && (queryFeatureAvailable || sqlScriptDevAvailable))) && <div className="datasets-query-editor">
            <div className="datasets-query-choice" role="group" aria-label="Jenis sumber">
              <button type="button" aria-pressed={sourceKind === 'table'} onClick={() => setSourceKind('table')}>Tabel / View</button>
              <button type="button" aria-pressed={sourceKind === 'query'} onClick={() => {setSourceKind('query');setMode('STORED');}}>SQL Query</button>
            </div>
            {sourceKind === 'query' && <SqlQueryWorkbench value={sourceSql} onChange={value => {sqlPreviewRevision.current++; setSourceSql(value); setSqlPreview(null); setError('');}} onRun={() => void previewSql()} busy={sqlPreviewBusy} preview={sqlPreview} knownColumns={sqlKnownColumns} sourceColumns={sqlSourceColumns} sources={sources} searchColumns={searchSqlColumns} connectionType={connections.find(item => item.connection_id.toLowerCase() === connection.toLowerCase())?.connector_type || connections.find(item => item.connection_id.toLowerCase() === connection.toLowerCase())?.connection_type || (connection.toLowerCase() === DEV_QUERY_PROBE_CONNECTION ? 'sqlserver' : '')} error={error ? datasetErrorMessage(error) : ''} usesConnectionCredentials={Boolean(nativeSqlPreview || (!queryFeatureAvailable && sqlScriptDevAvailable))} saveAvailable={Boolean(sqlScriptSaveAvailable || nativeSqlSaveAllowed)} nativeReadonlyTrial={Boolean(nativeSqlPreview)}/>}
          </div>}
          {typesenseSource && <p className="datasets-message" role="status">Baca collection melalui Direct access. Maksimal 10.000 dokumen atau respons 4 MiB per pembacaan; field scalar ditampilkan hingga 30 kolom.</p>}
          {!nativeSource && !typesenseSource && sqlScriptDevStatus === 'unavailable' && !queryFeatureAvailable && <p className="datasets-message" role="status">Editor SQL Query DEV belum aktif untuk koneksi ini atau akses edit tidak tersedia.</p>}
          {import.meta.env.DEV && !sqlScriptDevAvailable && connection.toLowerCase() === DEV_QUERY_PROBE_CONNECTION && queryProbeStatus && <div className="datasets-query-dev-probe">
            {queryProbeAvailable ? <>
              <button type="button" className="datasets-action" disabled={queryProbeBusy} onClick={() => void runQueryProbe()}>{queryProbeBusy ? 'Menguji akses baca…' : 'Uji akses BI dengan query tetap (DEV)'}</button>
              {queryProbeResult?.connection === connection && <p role="status">{queryProbeResult.message}</p>}
            </> : <p role="status">{queryProbeStatus === 'loading' ? 'Memeriksa kesiapan uji query DEV…'
              : queryProbeStatus === 'access_denied' ? 'Uji query DEV belum tersedia untuk akun ini. Periksa hak akses pada Connection bi.'
              : queryProbeStatus === 'other_connection' ? 'Connection ini bukan target uji query DEV.'
              : 'Uji query DEV belum aktif. Jalankan backend dengan scripts/start_dataset_query_probe_dev.sh, lalu refresh halaman.'}</p>}
          </div>}
          {!loading && !connections.length && !connectionError && <p className="datasets-message">Belum ada koneksi aktif. Tambahkan atau aktifkan koneksi melalui Connections.</p>}
          {sourceKind === 'table' && sourceError && <div className="datasets-source-error" role="alert"><span>{sourceError === 'DATASET_CONNECTION_METADATA_UNAVAILABLE' ? 'Metadata koneksi belum tersedia dari BEAM. Periksa apakah mode dataset sudah diterapkan dan koneksi masih aktif.' : sourceError === 'HTTP_404' ? 'Endpoint dataset belum tersedia. Pastikan backend yang terbaru sudah dijalankan.' : typesenseSource ? `Collection belum dapat dimuat (${sourceError}). Periksa izin baca API key dan koneksi Typesense.` : `Daftar tabel belum dapat dimuat (${sourceError}). Periksa layanan dataset, kebijakan jaringan, dan akses akun SQL.`}</span><button type="button" onClick={() => { setSourceError(''); setSourceLoading(true); setSourceAttempt(value => value + 1); }}>Coba lagi</button></div>}
          {sourceKind === 'table' && connection && !sourceLoading && !sourceError && !sources.length && <p className="datasets-source-error">{choosingDataset ? "Tidak ada dataset yang cocok. Periksa izin Service Account." : typesenseSource ? 'Tidak ada collection yang cocok atau dapat diakses oleh API key ini.' : sourceSearch ? 'Tidak ada tabel atau view yang cocok dengan pencarian.' : 'Tidak ada tabel atau view yang terlihat oleh akun SQL pada database ini.'}</p>}
        </section>
        <section className="datasets-create-step datasets-create-step-identity" aria-labelledby="ds52-identity">
          <div className="datasets-create-step-header"><span className="datasets-create-step-number">02</span><div><h2 id="ds52-identity">Identity</h2><p>Berikan nama yang mudah dikenali di katalog.</p></div></div>
          <div className="datasets-fields-grid datasets-create-fields">
            <label className="datasets-field">Nama dataset<input required maxLength={150} value={name} onChange={event => setName(event.target.value)} placeholder="Contoh: Pendapatan cabang" /></label>
            <label className="datasets-field">Deskripsi (opsional)<input maxLength={1000} value={description} onChange={event => setDescription(event.target.value)} placeholder="Kegunaan dataset" /></label>
          </div>
        </section>
        <section className="datasets-create-step datasets-create-step-mode" aria-labelledby="ds52-mode">
          <div className="datasets-create-step-header"><span className="datasets-create-step-number">03</span><div><h2 id="ds52-mode">Access mode</h2><p>Pilih cara CoreAnalytics membaca data.</p></div></div>
          <div className={`datasets-modes${sourceKind === 'query' ? ' datasets-modes--single' : ''}`} role="radiogroup" aria-label="Mode akses dataset">
          {sourceKind !== 'query' && <label className={`datasets-mode ${mode === 'DIRECT' ? 'is-selected' : ''}`}><input type="radio" name="dataset-mode" checked={mode === 'DIRECT'} onChange={() => setMode('DIRECT')} /><span className="datasets-mode-icon" aria-hidden="true">↗</span><span><strong>Direct access</strong><small>Mengakses sumber saat data dibutuhkan.</small></span></label>}
          {!typesenseSource && (!nativeSource || nativeStoredAllowed) && <label className={`datasets-mode ${mode === 'STORED' ? 'is-selected' : ''}`}><input type="radio" name="dataset-mode" checked={mode === 'STORED'} onChange={() => setMode('STORED')} /><span className="datasets-mode-icon" aria-hidden="true">◈</span><span><strong>Store in CoreAnalytics</strong><small>{sourceKind === 'query' ? 'Simpan hasil query sebagai Parquet melalui worker.' : 'Salin seluruh tabel/view ke Parquet melalui worker.'}</small></span></label>}
        </div>
        </section>
      </div>
      <aside className="datasets-aside datasets-create-inspector" aria-label="Ringkasan konfigurasi dataset">
        <div className="datasets-create-inspector-kicker"><span aria-hidden="true">◎</span> DATA INTELLIGENCE / SETUP</div>
        <div className="datasets-create-preview">
          <span className="datasets-create-preview-label">Dataset preview</span>
          <h2>{name.trim() || 'New dataset'}</h2>
          <p>{description.trim() || 'Review konfigurasi sebelum menyimpan dataset.'}</p>
        </div>
        <dl className="datasets-create-specs">
          <div><dt>Connection</dt><dd>{connections.find(item => item.connection_id === connection)?.connection_name || 'Belum dipilih'}</dd></div>
          <div><dt>Source</dt><dd>{sourceKind === 'query' ? 'SQL Query' : sourceIndex !== '' && sources[Number(sourceIndex)] ? `${sources[Number(sourceIndex)].schema}.${sources[Number(sourceIndex)].name}` : 'Belum dipilih'}</dd></div>
          <div><dt>Access Mode</dt><dd className="datasets-create-mode-value">{mode === 'DIRECT' ? 'DIRECT' : 'STORED'}</dd></div>
        </dl>
        <p className="datasets-create-mode-note">{mode === 'DIRECT' ? 'Data tetap berada di sumber dan dibaca melalui Data Explorer.' : 'Dataset akan diingest ke Parquet melalui worker. Status awal dapat dipantau dari katalog.'}</p>
        <div className="datasets-create-save-dock"><button type="submit" disabled={busy || !connection || (sourceKind === 'table' ? sourceIndex === '' : !(queryFeatureAvailable || sqlScriptSaveAvailable || nativeSqlSaveAllowed) || !sourceSql.trim()) || !name.trim()}>{busy ? 'Menyimpan…' : sourceKind === 'query' ? 'Simpan & antrekan dataset' : 'Save dataset'}<span aria-hidden="true">↗</span></button><small>{sourceKind === 'query' && !(queryFeatureAvailable || sqlScriptSaveAvailable || nativeSqlSaveAllowed) ? 'Preview tersedia; penyimpanan query belum aktif untuk connection ini.' : sourceKind === 'query' ? 'Simpan definisi dan antrekan ingest; worker memproses query.' : 'Konfigurasi dapat diperiksa kembali dari Dataset Details.'}</small></div>
      </aside>
    </form>}
    {scheduleTarget && <div className="datasets-schedule-overlay" role="presentation" onMouseDown={event=>{if(event.target===event.currentTarget)setScheduleTarget(null);}} onKeyDown={event=>{event.stopPropagation();}}>
      <div className="datasets-schedule-dialog" role="dialog" aria-modal="true" aria-label={`Pengaturan jadwal ${scheduleTarget.name}`}>
        <Scheduler key={`${scheduleTarget.type}:${scheduleTarget.id}`} target={scheduleTarget} onClose={()=>setScheduleTarget(null)} onSaved={()=>{setNotice(`Jadwal ${scheduleTarget?.name||'target'} tersimpan.`);setScheduleRevision(v=>v+1);}}/>
      </div>
    </div>}
  </section>;
}
import './aurora-datasets-glass.css';

import './aurora-datasets-v2.css';

import './aurora-command-deck-v3.css';

import './aurora-command-deck-v4.css';
import './aurora-command-deck-v5.css';
import './aurora-command-deck-v5-1.css';
import './aurora-command-deck-v5-2.css';
import './datasets-responsive-layout.css';
