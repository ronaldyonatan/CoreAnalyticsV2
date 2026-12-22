import { useEffect, useState } from 'react';
import { datasetSource, loadDatasetCatalog } from './datasetCatalog';
import type { CatalogDataset } from './datasetCatalog';
import { pipelineApi, pipelineUuid } from './pipelineMetadata';
import type { PipelineDocument } from './pipelineMetadata';
import './dataset-native-lineage.css';

type Summary = { pipeline_id: string; pipeline_name: string; version: number };
type Detail = Summary & { document: PipelineDocument };
type Model = { consumers: Detail[]; producer?: Summary; outputs: CatalogDataset[]; partial: boolean };
const same = (a?: string, b?: string) => !!a && !!b && a.toLowerCase() === b.toLowerCase();

import LineageImpact from './LineageImpact';
import { lineageEnabled } from './lineageLoader';
export default function DatasetNativeLineage({dataset}:{dataset:CatalogDataset}){
  return lineageEnabled ? <LineageImpact root={{kind:'dataset',id:dataset.dataset_id,name:dataset.dataset_name}}/> : <LegacyLineage dataset={dataset}/>;
}

function LegacyLineage({ dataset }: { dataset: CatalogDataset }) {
  const [model, setModel] = useState<Model | null>(null);
  const [error, setError] = useState(false);
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    const signal = controller.signal;
    setError(false);
    async function read() {
      const [summaries, catalog] = await Promise.all([
        pipelineApi<Summary[]>('', undefined, signal), loadDatasetCatalog(signal, true),
      ]);
      if (!Array.isArray(summaries)) throw Error('PIPELINE_METADATA_UNAVAILABLE');
      const details: Detail[] = [];
      let partial = catalog.notices.length > 0;
      // Limit concurrent requests; every detail is authorized by the existing API.
      for (let i=0; i<summaries.length && !signal.aborted; i+=5) {
        const results = await Promise.allSettled(summaries.slice(i,i+5).map(p=>pipelineApi<Detail>('/'+pipelineUuid(p.pipeline_id),undefined,signal)));
        for (const result of results) {
          if (result.status === 'rejected') {
            if (/AUTH_REQUIRED|DATA_STUDIO_FORBIDDEN/.test(String(result.reason))) throw result.reason;
            partial = true;
          } else if (Array.isArray(result.value?.document?.nodes)) details.push(result.value);
          else partial = true;
        }
      }
      if (signal.aborted) return;
      const consumers = details.filter(p=>p.document.nodes.some(n=>n.data.label==='Input Dataset' && same(n.data.datasetId,dataset.dataset_id)));
      const producer = dataset.access_mode==='PARQUET' ? summaries.find(p=>same(p.pipeline_id,dataset.pipeline_id)) : undefined;
      const outputs = catalog.items.filter(d=>d.access_mode==='PARQUET' && consumers.some(p=>same(p.pipeline_id,d.pipeline_id)));
      setModel({consumers,producer,outputs,partial});
    }
    read().catch(()=>{if(!signal.aborted){setModel(null);setError(true);}});
    return ()=>controller.abort();
  },[dataset.dataset_id,dataset.pipeline_id,dataset.access_mode,revision]);
  return <section className="ca-dataset-lineage" aria-label="Dataset lineage">
    <header><div><small>DATA INTELLIGENCE / LINEAGE</small><h2>Data Lineage</h2><p>Relasi dari metadata pipeline yang dapat Anda akses. Referensi input berasal dari definisi tersimpan, bukan bukti job berhasil.</p></div><button type="button" className="datasets-action" onClick={()=>setRevision(v=>v+1)}>Refresh</button></header>
    {error ? <p role="alert">Lineage belum dapat dimuat. Periksa sesi atau layanan metadata, lalu Refresh.</p> : !model ? <p role="status">Memuat metadata lineage…</p> : <>
      {model.partial && <p role="status">Sebagian metadata belum tersedia. Relasi yang ditampilkan mungkin belum lengkap.</p>}
      <div className="ca-dataset-lineage-scroll"><div className="ca-dataset-lineage-grid">
        <div><h3>01 / UPSTREAM</h3><article><small>{dataset.access_mode==='PARQUET'?'PRODUCER PIPELINE':'SOURCE CONNECTION'}</small><strong>{model.producer?.pipeline_name || dataset.connection_name || 'Tidak tersedia'}</strong><span>{dataset.access_mode==='PARQUET'?`Output version ${dataset.version ?? '—'}`:datasetSource(dataset)}</span></article></div>
        <div className="ca-dataset-lineage-arrow" aria-hidden="true">→</div>
        <div><h3>02 / DATASET</h3><article className="is-current"><small>{dataset.access_mode}</small><strong>{dataset.dataset_name}</strong><span>{dataset.storage_status || '—'}{typeof dataset.row_count==='number'?` · ${dataset.row_count.toLocaleString('id-ID')} rows`:''}</span></article></div>
        <div className="ca-dataset-lineage-arrow" aria-hidden="true">{model.consumers.length?'→':''}</div>
        <div><h3>03 / CONSUMER PIPELINES</h3>{model.consumers.length?model.consumers.map(p=><details key={p.pipeline_id}><summary>{p.pipeline_name}</summary><small>Definisi tersimpan v{p.version}</small><p>Input dataset: {dataset.dataset_name}</p><p>Output terdaftar pada pipeline ini (tidak membuktikan hasil berasal dari versi input terbaru):</p>{model.outputs.filter(o=>same(o.pipeline_id,p.pipeline_id)).map(o=><article key={o.dataset_id}><strong>{o.dataset_name}</strong><span>Parquet · v{o.version ?? '—'}</span></article>)}</details>):<p>Belum ditemukan referensi input pada pipeline yang dapat diakses.</p>}</div>
      </div></div>
      <p className="ca-dataset-lineage-note">Relasi chart/dashboard, riwayat eksekusi lintas versi, dan lineage transitif belum tersedia pada tampilan ini.</p>
    </>}
  </section>;
}
