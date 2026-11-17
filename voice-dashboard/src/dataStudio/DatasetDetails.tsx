import StudioRunStatus from './StudioRunStatus';
import { datasetRunTarget } from './datasetHistoryApi';
import { useState } from 'react';
import type { CatalogDataset } from './datasetCatalog';
import { datasetKind, DATASET_KIND_INFO, datasetSource, isQueryDataset } from './datasetCatalog';
import DataExplorer, { loadSavedQuery, refreshSavedQuery } from './DataExplorer';
import SavedQueryDetails from './SavedQueryDetails';
import DatasetRowAccess from './DatasetRowAccess';
import DatasetHistory from './DatasetHistory';
import OwnershipPicker from './OwnershipPicker';
import ParquetStorageDelete from './ParquetStorageDelete';
import DatasetCatalogArchive from './DatasetCatalogArchive';
import './dataset-row-access.css';

type Tab = 'overview' | 'data' | 'pdp' | 'history';
const tabs: { id: Tab; label: string }[] = [
  { id: 'overview', label: 'Overview' }, { id: 'data', label: 'Data' }, { id: 'pdp', label: 'Data Access / PDP' }, { id: 'history', label: 'History' },
];
export default function DatasetDetails({ dataset, initialTab, onBack, onStorageDeleted, onArchived, onDirtyChange }: {
  dataset: CatalogDataset; initialTab: Tab; onBack: () => void;
  onStorageDeleted: () => Promise<void>; onDirtyChange?: (dirty: boolean) => void;
  onArchived?: () => Promise<void>;
}) {
  const [tab, setTab] = useState(initialTab);
  const [dirty, setDirty] = useState(false);
  const runTarget=datasetRunTarget(dataset);
  const output = dataset.access_mode === 'PARQUET';
  function leave(next: () => void) {
    if (dirty && !window.confirm('Draft akses data belum disimpan. Tinggalkan halaman dan buang perubahan?')) return;
    next();
  }
  function selectTab(next: Tab, focus = false) {
    if (next !== tab) leave(() => { setTab(next); if (focus) document.getElementById(`dataset-tab-${next}`)?.focus(); });
  }
  return <section className="dataset-details-page" aria-label={`Dataset ${dataset.dataset_name}`}>
    <header className="dataset-details-header">
      <button type="button" className="datasets-action" onClick={() => leave(onBack)}>← Datasets</button>
      <div className="dataset-details-identity"><small>DATASET / {DATASET_KIND_INFO[datasetKind(dataset)].label}</small><h1>{dataset.dataset_name}</h1><p>{datasetSource(dataset)}</p></div>
    </header>
    {runTarget&&tab!=='history'&&<StudioRunStatus kind={runTarget.type==='PIPELINE'?'pipeline':'ingest'} id={runTarget.id} onDetails={()=>selectTab('history')}/>}
    <div className="dataset-details-tabs" role="tablist" aria-label="Bagian dataset">
      {tabs.map(({ id, label }, index) => <button key={id} type="button" role="tab" id={`dataset-tab-${id}`} aria-controls={`dataset-panel-${id}`} aria-selected={tab === id} tabIndex={tab === id ? 0 : -1} onClick={() => selectTab(id)} onKeyDown={event => {
        let next: number;
        switch (event.key) {
          case 'ArrowLeft': next = (index + tabs.length - 1) % tabs.length; break;
          case 'ArrowRight': next = (index + 1) % tabs.length; break;
          case 'Home': next = 0; break;
          case 'End': next = tabs.length - 1; break;
          default: return;
        }
        event.preventDefault(); selectTab(tabs[next].id, true);
      }}>{label}</button>)}
    </div>
    {tab === 'overview' && <div id="dataset-panel-overview" role="tabpanel" aria-labelledby="dataset-tab-overview" className="dataset-overview-panel">
      <h2>Overview</h2><dl><dt>Nama dataset</dt><dd>{dataset.dataset_name}</dd><dt>Sumber</dt><dd>{datasetSource(dataset)}</dd><dt>Penyimpanan</dt><dd>{dataset.storage_status || '—'}</dd><dt>Owner</dt><dd>{dataset.owner_name || 'Belum tersedia'}</dd></dl>
      {!output && onArchived && <DatasetCatalogArchive dataset={dataset} onArchived={onArchived}/>}
      <h2>Ownership & Sharing</h2><OwnershipPicker objectType={output && dataset.pipeline_id ? 'PIPELINE' : 'DATASET'} objectId={output && dataset.pipeline_id ? dataset.pipeline_id : dataset.dataset_id} fallbackOwner={dataset.owner_name}/>
      {isQueryDataset(dataset) && <SavedQueryDetails datasetId={dataset.dataset_id} load={loadSavedQuery} onRefresh={refreshSavedQuery}/>}
      {dataset.access_mode !== 'DIRECT' && <details className="ca-explorer-storage-actions"><summary>Storage actions <span>Penghapusan output Parquet</span></summary><div className="ca-explorer-storage-danger"><p>Menghapus file output Parquet, bukan definisi dataset atau tabel sumber.</p><ParquetStorageDelete dataset={dataset} onDeleted={onStorageDeleted}/></div></details>}
    </div>}
    {tab === 'data' && <div id="dataset-panel-data" role="tabpanel" aria-labelledby="dataset-tab-data" className="dataset-data-panel">
      <DataExplorer key={dataset.dataset_id} initialDatasetId={dataset.dataset_id} initialDataset={dataset} initialParquet={output} embedded initialTab="data"/>
    </div>}
    {tab === 'history' && <div id="dataset-panel-history" role="tabpanel" aria-labelledby="dataset-tab-history"><DatasetHistory dataset={dataset}/></div>}
    {tab === 'pdp' && <div id="dataset-panel-pdp" role="tabpanel" aria-labelledby="dataset-tab-pdp">
      {output ? <div className="dataset-overview-panel" role="status"><h2>Data Access / PDP</h2><p>Policy dataset belum tersedia untuk output ETL. Akses output tetap mengikuti izin pipeline dan pemeriksaan sumber data.</p></div> : <DatasetRowAccess stored={dataset.access_mode === 'STORED'} datasetId={dataset.dataset_id} onDirtyChange={value => { setDirty(value); onDirtyChange?.(value); }}/>}
    </div>}
  </section>;
}
