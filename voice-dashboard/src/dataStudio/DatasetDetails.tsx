import { coreConfirm } from '../components/coreDialog';
import StudioRunStatus from './StudioRunStatus';
import { useStudioTabTransition } from './useStudioTabTransition';
import { datasetRunTarget } from './datasetHistoryApi';
import { useEffect, useState } from 'react';
import { readNavigation, writeNavigation } from '../navigationSession';
import type { CatalogDataset } from './datasetCatalog';
import { datasetKind, DATASET_KIND_INFO, datasetSource, isQueryDataset, isDatasetSnapshot, isNativeDataset, isNativeStoredDataset, isNativePipelineOutput, nativeDatasetUrl } from './datasetCatalog';
import DatasetAnalyze from './DatasetAnalyze';
import DataExplorer, { loadSavedQuery, refreshSavedQuery } from './DataExplorer';
import SavedQueryDetails from './SavedQueryDetails';
import DatasetRowAccess from './DatasetRowAccess';
import DatasetHistory from './DatasetHistory';
import DatasetNativeLineage from './DatasetNativeLineage';
import OwnershipPicker from './OwnershipPicker';
import ParquetStorageDelete from './ParquetStorageDelete';
import DatasetCatalogArchive from './DatasetCatalogArchive';
import NativeDatasetSettings from './NativeDatasetSettings';
import NativeObjectSharing from './NativeObjectSharing';
import NativeSQLQueryDetails from './NativeSQLQueryDetails';
import DatasetHistoricalValidation from './DatasetHistoricalValidation';
import './dataset-row-access.css';

type Tab = 'overview' | 'analyze' | 'data' | 'query' | 'pdp' | 'history' | 'lineage' | 'validation';
const tabs: { id: Tab; label: string }[] = [
  { id: 'overview', label: 'Overview' }, { id: 'data', label: 'Data' }, { id: 'analyze', label: 'Analyze' }, { id: 'query', label: 'SQL Query' }, { id: 'validation', label: 'Data Forensics' }, { id: 'pdp', label: 'Data Access / PDP' }, { id: 'history', label: 'History' }, { id: 'lineage', label: 'Lineage' },
];
export default function DatasetDetails({ en=false, canSaveQuery, canForensics, canSchedule, dataset, initialTab, onBack, onStorageDeleted, onArchived, onNativeChanged, onDirtyChange, onRefreshStored, refreshBusy, userId }: {
  canSaveQuery: boolean; en?:boolean; canForensics?: boolean; canSchedule?: boolean; dataset: CatalogDataset; initialTab: Tab; onBack: () => void;
  userId?: string;
  onStorageDeleted: () => Promise<void>; onDirtyChange?: (dirty: boolean) => void;
  onArchived?: () => Promise<void>;
  onRefreshStored?: () => Promise<void>;
  refreshBusy?: boolean;
  onNativeChanged?: (action: 'UPDATE' | 'ARCHIVE' | 'RESTORE') => Promise<void>;
}) {
  const [tab, setTab] = useState<Tab>(() => {
    const saved = readNavigation<{ tab?: Tab }>(`studio-dataset:${dataset.dataset_id}`, userId);
    return tabs.some(item => item.id === saved?.tab) ? saved!.tab! : initialTab;
  });
  useEffect(() => { writeNavigation(`studio-dataset:${dataset.dataset_id}`, userId, { tab }); }, [dataset.dataset_id, userId, tab]);
  const { contentRef, transition } = useStudioTabTransition();
  const [dirty, setDirty] = useState(false);
  const snapshot = isDatasetSnapshot(dataset);
  const nativeStored = isNativeStoredDataset(dataset);
  const [refreshError, setRefreshError] = useState('');
  const refreshPending = ['QUEUED', 'RUNNING'].includes(dataset.refresh_status ?? '');
  const runTarget = snapshot || nativeStored ? null : datasetRunTarget(dataset);
  const native = isNativeDataset(dataset) || nativeStored || isNativePipelineOutput(dataset);
  const nativePdp = isNativeDataset(dataset) && ['sqlserver', 'postgresql'].includes(dataset.connector_type || '') && dataset.effective_role === 'OWNER';
  const nativeQuery = nativeStored && isQueryDataset(dataset) && !dataset.archived
    && canSaveQuery;
  const nativeHistory=nativeStored && !dataset.archived && import.meta.env.VITE_STUDIO_DATASET_REFRESH==='YES_LOCAL_ONLY';
  const canAnalyze = import.meta.env.VITE_STUDIO_ANALYZE==='YES_LOCAL_ONLY' && !dataset.archived
    && (nativeStored || isNativePipelineOutput(dataset)) && dataset.storage_status==='READY';
  const availableTabs = tabs.filter(option => option.id==='analyze' ? canAnalyze : (nativeHistory && option.id==='history') ? true : option.id === 'validation' ? canForensics && nativeStored && ['YES_LOCAL_ONLY', 'oss'].includes(import.meta.env.VITE_STUDIO_HISTORICAL_VALIDATION) : option.id === 'query' ? nativeQuery : option.id === 'overview' || option.id === 'lineage' || (!snapshot && (!native || option.id === 'data' || (nativePdp && option.id === 'pdp'))));
  const currentTab = availableTabs.some(option => option.id === tab) ? tab : 'overview';
  const output = dataset.access_mode === 'PARQUET';
  function markDirty(value: boolean) {
    setDirty(value);
    onDirtyChange?.(value);
  }
  async function leave(next: () => void) {
    if (dirty && !await coreConfirm('Perubahan belum disimpan. Tinggalkan halaman dan buang perubahan?')) return;
    if (dirty) markDirty(false);
    next();
  }
  function selectTab(next: Tab, focus = false) {
    if (next !== currentTab) leave(() => {
      const direction = availableTabs.findIndex(item => item.id === next) < availableTabs.findIndex(item => item.id === currentTab) ? 'back' : 'forward';
      transition(() => setTab(next), direction);
      if (focus) document.getElementById(`dataset-tab-${next}`)?.focus();
    });
  }
  async function refreshStored() {
    setRefreshError('');
    try {
      await onRefreshStored?.();
    } catch (error) {
      setRefreshError(error instanceof Error ? error.message : 'DATASET_REFRESH_UNAVAILABLE');
    }
  }
  return <section className="dataset-details-page" aria-label={`Dataset ${dataset.dataset_name}`}>
    <header className="dataset-details-header">
      <button type="button" className="datasets-action" onClick={() => leave(onBack)}>← Datasets</button>
      <div className="dataset-details-identity"><small>DATASET / {DATASET_KIND_INFO[datasetKind(dataset)].label}</small><h1>{dataset.dataset_name}</h1><p>{datasetSource(dataset)}</p></div>
    </header>
    {runTarget&&currentTab!=='history'&&<StudioRunStatus kind={runTarget.type==='PIPELINE'?'pipeline':'ingest'} id={runTarget.id} onDetails={native ? undefined : ()=>selectTab('history')}/>}
    <div className="dataset-details-tabs" role="tablist" aria-label="Bagian dataset">
      {availableTabs.map(({ id, label }, index) => <button key={id} type="button" role="tab" id={`dataset-tab-${id}`} aria-controls={`dataset-panel-${id}`} aria-selected={currentTab === id} tabIndex={currentTab === id ? 0 : -1} onClick={() => selectTab(id)} onKeyDown={event => {
        let next: number;
        switch (event.key) {
          case 'ArrowLeft': next = (index + availableTabs.length - 1) % availableTabs.length; break;
          case 'ArrowRight': next = (index + 1) % availableTabs.length; break;
          case 'Home': next = 0; break;
          case 'End': next = availableTabs.length - 1; break;
          default: return;
        }
        event.preventDefault(); selectTab(availableTabs[next].id, true);
      }}>{label}</button>)}
    </div>
    <div ref={contentRef} className="studio-tab-content">
    {currentTab === 'overview' && <div id="dataset-panel-overview" role="tabpanel" aria-labelledby="dataset-tab-overview" className="dataset-overview-panel">
      <h2>Overview</h2><dl><dt>Nama dataset</dt><dd>{dataset.dataset_name}</dd><dt>Sumber</dt><dd>{datasetSource(dataset)}</dd><dt>Penyimpanan</dt><dd>{dataset.storage_status || '—'}</dd><dt>Owner</dt><dd>{dataset.owner_name || 'Belum tersedia'}</dd></dl>
      {dataset.description && <p>{dataset.description}</p>}
      {nativeStored && <div>
        {onRefreshStored && !dataset.archived && <button type="button" className="datasets-action" disabled={refreshBusy || refreshPending} onClick={() => void refreshStored()}>Refresh data</button>}
        {dataset.refresh_status && <p role="status">Ingest {dataset.refresh_status}{dataset.refresh_error ? ` (${dataset.refresh_error})` : ''}</p>}
        {typeof dataset.row_count === 'number' && <p>{dataset.row_count.toLocaleString('id-ID')} baris tersedia</p>}
        {refreshError && <p role="alert">Refresh data gagal ({refreshError}).</p>}
      </div>}
      {dataset.private_output && <p>Hasil pribadi dari sumber dengan PDP aktif. Akses mengikuti policy yang digunakan saat pipeline dijalankan.</p>}
      {snapshot && <p role="status">Snapshot katalog dari PostgreSQL. Buka kembali setelah BEAM tersedia untuk melihat data atau menjalankan dataset.</p>}
      {(isNativeDataset(dataset) || nativeStored) && onNativeChanged && <NativeDatasetSettings stored={nativeStored} datasetId={dataset.dataset_id} onChanged={onNativeChanged} onDirtyChange={markDirty}/>}
      {(isNativeDataset(dataset) || nativeStored) && !dataset.archived && <NativeObjectSharing kind="DATASET" id={dataset.dataset_id}
        objectName={dataset.dataset_name} metadataOnly={nativeStored} onTransferred={()=>void onNativeChanged?.('UPDATE')}/>}
      {!native && !snapshot && !output && onArchived && <DatasetCatalogArchive dataset={dataset} onArchived={onArchived}/>}
      {!native && !snapshot && <><h2>Ownership & Sharing</h2><OwnershipPicker objectType={output && dataset.pipeline_id ? 'PIPELINE' : 'DATASET'} objectId={output && dataset.pipeline_id ? dataset.pipeline_id : dataset.dataset_id} fallbackOwner={dataset.owner_name}/></>}
      {!snapshot && !native && isQueryDataset(dataset) && <SavedQueryDetails datasetId={dataset.dataset_id} load={loadSavedQuery} onRefresh={refreshSavedQuery}/>}
      {dataset.access_mode !== 'DIRECT' && !native && !snapshot && <details className="ca-explorer-storage-actions"><summary>Storage actions <span>Penghapusan output Parquet</span></summary><div className="ca-explorer-storage-danger"><p>Menghapus file output Parquet, bukan definisi dataset atau tabel sumber.</p><ParquetStorageDelete dataset={dataset} onDeleted={onStorageDeleted}/></div></details>}
    </div>}
    {currentTab === 'analyze' && <div id="dataset-panel-analyze" role="tabpanel" aria-labelledby="dataset-tab-analyze">
      <DatasetAnalyze en={en} dataset={dataset}/>
    </div>}
    {currentTab === 'data' && <div id="dataset-panel-data" role="tabpanel" aria-labelledby="dataset-tab-data" className="dataset-data-panel">
      <DataExplorer key={dataset.dataset_id} initialDatasetId={dataset.dataset_id} initialDataset={dataset} initialParquet={output} embedded initialTab="data"/>
    </div>}
    {currentTab === 'query' && nativeQuery && <div id="dataset-panel-query" role="tabpanel" aria-labelledby="dataset-tab-query"><NativeSQLQueryDetails datasetName={dataset.dataset_name} datasetId={dataset.dataset_id} pending={refreshPending} onDirtyChange={markDirty} onChanged={onNativeChanged ? () => onNativeChanged('UPDATE') : undefined}/></div>}
    {currentTab === 'validation' && <div id="dataset-panel-validation" role="tabpanel" aria-labelledby="dataset-tab-validation"><DatasetHistoricalValidation datasetId={dataset.dataset_id} canConfigure={dataset.effective_role==='OWNER'}/></div>}
    {currentTab === 'lineage' && <div id="dataset-panel-lineage" role="tabpanel" aria-labelledby="dataset-tab-lineage"><DatasetNativeLineage key={dataset.dataset_id} dataset={dataset}/></div>}
    {currentTab === 'history' && <div id="dataset-panel-history" role="tabpanel" aria-labelledby="dataset-tab-history"><DatasetHistory canSchedule={canSchedule} dataset={dataset} onNativeRefresh={onRefreshStored} refreshBusy={refreshBusy||refreshPending}/></div>}
    {currentTab === 'pdp' && <div id="dataset-panel-pdp" role="tabpanel" aria-labelledby="dataset-tab-pdp">
      {output ? <div className="dataset-overview-panel" role="status"><h2>Data Access / PDP</h2><p>Policy dataset belum tersedia untuk output ETL. Akses output tetap mengikuti izin pipeline dan pemeriksaan sumber data.</p></div> : <DatasetRowAccess stored={dataset.access_mode === 'STORED'} datasetId={dataset.dataset_id} nativeUrl={nativePdp ? nativeDatasetUrl(dataset.connection_id,dataset.dataset_id) : undefined} onDirtyChange={markDirty}/>}
    </div>}
    </div>
  </section>;
}
