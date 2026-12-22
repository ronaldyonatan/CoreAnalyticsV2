import { coreConfirm } from '../components/coreDialog';
import {  UniverseTable , UniverseToolbar } from '../design-system/components/universe';
import { useEffect, useMemo, useRef, useState } from 'react';
import { pipelineApi, pipelineMessage, pipelineUuid } from './pipelineMetadata';
import type { PipelineDocument } from './pipelineMetadata';
import PipelineLineage from './PipelineLineage';
import './studio-dense-tables.css';

type Job = { integration_metrics_json?: string; run_id: string; pipeline_id: string; pipeline_name: string; version: number; status: string; created_at: string; started_at?: string | null; finished_at?: string | null; error_code?: string | null; cancel_requested?: boolean; output_count?: number };
type Output = { output_version_id?: string; output_node_id: string; output_name: string; row_count: number; schema_json: string };
type JobDetail = Job & { outputs_json?: string };
type PipelineDetail = { document: PipelineDocument; pipeline_name: string; version: number };
const statusNames: Record<string, string> = { QUEUED: 'Antrean', RUNNING: 'Berjalan', SUCCEEDED: 'Selesai', FAILED: 'Gagal', CANCELLED: 'Dibatalkan' };
const goodDate = (value?: string | null) => {
  if (!value) return '—';
  const date = new Date(/(?:Z|[+-]\d\d:\d\d)$/.test(value) ? value : value + 'Z');
  return Number.isNaN(date.getTime()) ? '—' : date.toLocaleString('id-ID', { dateStyle: 'medium', timeStyle: 'short' });
};
const duration = (job: Job) => {
  if (!job.started_at) return '—';
  const start = Date.parse(job.started_at + (/Z|[+-]\d\d:\d\d$/.test(job.started_at) ? '' : 'Z'));
  const end = job.finished_at ? Date.parse(job.finished_at + (/Z|[+-]\d\d:\d\d$/.test(job.finished_at) ? '' : 'Z')) : Date.now();
  if (!Number.isFinite(start) || !Number.isFinite(end) || end < start) return '—';
  const seconds = Math.round((end - start) / 1000);
  return seconds < 60 ? `${seconds} dtk` : `${Math.floor(seconds / 60)}m ${seconds % 60}d`;
};
function schemaColumns(value: string): { name: string; type: unknown }[] {
  try { const schema = JSON.parse(value); return Array.isArray(schema.fields) ? schema.fields : []; } catch { return []; }
}
function validOutputs(value?: string): Output[] {
  try { const result = JSON.parse(value || '[]'); return Array.isArray(result) ? result : []; } catch { return []; }
}
export default function JobMonitor({ onExplore, onExploreSource, onOpenCanvas, view = 'history', pipelineId }: { onExplore?: (id: string) => void; onExploreSource?: (id: string, isParquet: boolean) => void; onOpenCanvas?: () => void; view?: 'history' | 'lineage'; pipelineId: string }) {
  const [jobs, setJobs] = useState<Job[]>([]);
  const [error, setError] = useState('');
  const [attempt, setAttempt] = useState(0);
  const [busy, setBusy] = useState('');
  const [filter, setFilter] = useState('');
  const [status, setStatus] = useState('ALL');
  const [selectedRun, setSelectedRun] = useState('');
  const [detail, setDetail] = useState<JobDetail | null>(null);
  const [pipeline, setPipeline] = useState<PipelineDetail | null>(null);
  const [detailError, setDetailError] = useState('');
  const [jobsLoading, setJobsLoading] = useState(true);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailAttempt, setDetailAttempt] = useState(0);
  const foregroundRefresh = useRef(true);
  useEffect(() => {
    const controller = new AbortController(); let timer: ReturnType<typeof setTimeout>;
    if (foregroundRefresh.current) { setJobsLoading(true); setError(''); }
    foregroundRefresh.current = false;
    async function refresh() {
      try {
        const result = await pipelineApi<Job[]>('/jobs', undefined, controller.signal);
        if (!controller.signal.aborted) { setJobs(result);  setError(''); }
      } catch (err) { if (!controller.signal.aborted) setError(pipelineMessage(err)); }
      finally {
        if (!controller.signal.aborted) {
          setJobsLoading(false);
          timer = setTimeout(() => void refresh(), 5000);
        }
      }
    }
    void refresh(); return () => { controller.abort(); clearTimeout(timer); };
  }, [attempt]);
  function refreshJobs() {
    foregroundRefresh.current = true;
    setJobsLoading(true); setAttempt(v => v + 1);
  }
  const scopedJobs = useMemo(() => jobs.filter(j => j.pipeline_id.toLowerCase() === pipelineId.toLowerCase()).sort((a,b) => (b.created_at || '').localeCompare(a.created_at || '')), [jobs, pipelineId]);
  const mostRecent = scopedJobs[0] || null;
  const filtered = useMemo(() => scopedJobs.filter(j => (status === 'ALL' || j.status === status) && (`${j.pipeline_name} ${j.run_id}`).toLowerCase().includes(filter.toLowerCase())), [scopedJobs, filter, status]);
  function selectJob(job: Job) {
    setSelectedRun(job.run_id); setDetail(null); setPipeline(null); setDetailError(''); setDetailLoading(true);
    setDetailAttempt(v => v + 1);
  }
  useEffect(() => {
    if (!selectedRun) { setDetail(null); setPipeline(null); setDetailError(''); setDetailLoading(false); return; }
    const controller = new AbortController();
    setDetail(null); setPipeline(null); setDetailError(''); setDetailLoading(true);
    async function loadDetail() {
      try {
        const selected = await pipelineApi<JobDetail>('/jobs/' + pipelineUuid(selectedRun), undefined, controller.signal);
        if (controller.signal.aborted) return;
        setDetail(selected);
        if (view === 'lineage') {
          const version = encodeURIComponent(String(selected.version));
          const result = await pipelineApi<PipelineDetail>('/' + pipelineUuid(selected.pipeline_id) + '?version=' + version, undefined, controller.signal);
          if (!controller.signal.aborted) setPipeline(result);
        }
      } catch (err) { if (!controller.signal.aborted) setDetailError(pipelineMessage(err)); }
      finally { if (!controller.signal.aborted) setDetailLoading(false); }
    }
    void loadDetail();
    return () => controller.abort();
  }, [selectedRun, detailAttempt, view, pipelineId]);
  useEffect(() => {
    if (view !== 'lineage' || jobsLoading || !mostRecent || selectedRun) return;
    setSelectedRun(mostRecent.run_id); setDetailLoading(true);
  }, [mostRecent?.run_id, selectedRun, view, jobsLoading]);
  async function cancel(id: string) {
    if (!await coreConfirm('Batalkan job yang sedang berjalan?')) return;
    setBusy(id);
    try { await pipelineApi('/jobs/' + pipelineUuid(id) + '/cancel', {}); setAttempt(v => v + 1); }
    catch (err) { setError(pipelineMessage(err)); } finally { setBusy(''); }
  }
  useEffect(()=>{if(!detail||view==='lineage')return;const close=(event:KeyboardEvent)=>{if(event.key==='Escape'){setSelectedRun('');setDetail(null);}};document.addEventListener('keydown',close);return()=>document.removeEventListener('keydown',close);},[detail,view]);
  const outputs = validOutputs(detail?.outputs_json);
  if (view === 'lineage') {
    return <section className="studio-etl-monitor studio-etl-monitor--lineage" aria-label="Pipeline lineage">
      {error && <p role="alert" className="studio-etl-error">{error}</p>}
      {!jobsLoading && !error && !scopedJobs.length && <p>Belum ada run untuk pipeline ini.</p>}
      {detailError && <p role="alert" className="studio-etl-error">{detailError}</p>}
      {jobsLoading || detailLoading || (!!mostRecent && !selectedRun) ? <div className="studio-loading" role="status" aria-live="polite"><span className="studio-loading-spinner" aria-hidden="true"/><strong>Memuat lineage pipeline…</strong><span>Menunggu riwayat run, detail job, dan struktur pipeline selesai dimuat.</span></div> : detail && pipeline && <PipelineLineage pipelineName={pipeline.pipeline_name} document={pipeline.document} outputs={outputs} version={detail.version} onExplore={onExplore} onExploreSource={onExploreSource} onOpenCanvas={onOpenCanvas} />}
    </section>;
  }
  return <section className="studio-etl-monitor studio-etl-monitor-compact" aria-label="Spark jobs and history">
    <UniverseToolbar className="studio-etl-filters"><input aria-label="Cari pipeline atau run ID" placeholder="Cari pipeline / Run ID…" value={filter} onChange={e => setFilter(e.target.value)} /><select aria-label="Filter status run" value={status} onChange={e => setStatus(e.target.value)}><option value="ALL">Semua status</option>{Object.entries(statusNames).map(([key,label]) => <option key={key} value={key}>{label}</option>)}</select><span className="dense-table-count">{filtered.length} run</span><button type="button" disabled={jobsLoading} onClick={refreshJobs} aria-label="Muat ulang riwayat">↻</button></UniverseToolbar>
    {error && <p role="alert" className="studio-etl-error">{error}</p>}
    {!jobsLoading && !error && !scopedJobs.length && <p>Belum ada job. Simpan dan jalankan pipeline dari tab ETL & Pipeline.</p>}
    <div className="studio-dense-table-wrap"><UniverseTable className="studio-dense-table"><thead><tr><th>Pipeline</th><th>Run ID</th><th>Versi</th><th>Antre</th><th>Mulai</th><th>Selesai</th><th>Durasi</th><th>Status</th><th>Output</th><th>Written</th><th>Rejected</th><th>Error</th><th>Aksi</th></tr></thead><tbody>
      {jobsLoading&&<tr><td colSpan={13}>Memuat riwayat…</td></tr>}
      {!jobsLoading&&!filtered.length&&<tr><td colSpan={13}>Belum ada run pada filter ini.</td></tr>}
      {!jobsLoading&&filtered.map(job=>{const metrics=integrationMetrics(job.integration_metrics_json||'[]');return <tr key={job.run_id} className={selectedRun===job.run_id?'is-selected':''}>
        <td title={job.pipeline_name}>{job.pipeline_name}</td><td className="dense-run-id" title={job.run_id}>{job.run_id}</td><td>v{job.version}</td>
        <td>{goodDate(job.created_at)}</td><td>{goodDate(job.started_at)}</td><td>{goodDate(job.finished_at)}</td><td>{duration(job)}</td>
        <td><span className={'studio-etl-status status-'+job.status.toLowerCase()}>{statusNames[job.status]||job.status}</span></td><td>{job.output_count??0}</td>
        <td>{metrics.length?metrics.reduce((sum,item)=>sum+item.records_written,0):'—'}</td><td>{metrics.length?metrics.reduce((sum,item)=>sum+item.records_rejected,0):'—'}</td>
        <td title={job.error_code||''}>{job.error_code||'—'}</td><td className="dense-table-actions"><button type="button" disabled={busy===job.run_id} onClick={()=>selectJob(job)}>Detail</button>{['QUEUED','RUNNING'].includes(job.status)&&!job.cancel_requested&&<button type="button" disabled={!!busy} onClick={()=>void cancel(job.run_id)}>Batalkan</button>}</td>
      </tr>;})}
    </tbody></UniverseTable></div>
    {detailError && <p role="alert" className="studio-etl-error">{detailError}</p>}
    {detailLoading && <div className="studio-loading" role="status" aria-live="polite"><span className="studio-loading-spinner" aria-hidden="true"/><strong>Memuat detail job…</strong><span>Menunggu detail run dan metadata output selesai dimuat.</span></div>}
    {!detailLoading && detail && <div className="studio-dense-overlay" onClick={event=>{if(event.target===event.currentTarget){setSelectedRun('');setDetail(null);}}}><div className="studio-etl-detail studio-dense-dialog" role="dialog" aria-modal="true" aria-label="Detail run ETL"><div className="studio-etl-detail-heading"><div><strong>{detail.pipeline_name}</strong><small>Run ID: {detail.run_id} · versi {detail.version}</small></div><button type="button" onClick={() => { setSelectedRun(''); setDetail(null); setPipeline(null); setDetailError(''); }}>Tutup</button></div>
      {detail.integration_metrics_json && <div className="integration-preview"><table><caption>Destination results</caption><thead><tr><th>Read</th><th>Transformed</th><th>Written</th><th>Failed</th><th>Rejected</th><th>Uncertain</th><th>Retries</th></tr></thead><tbody>{integrationMetrics(detail.integration_metrics_json).map((item,index)=><tr key={index}><td>{item.records_read}</td><td>{item.records_transformed}</td><td>{item.records_written}</td><td>{item.records_failed??0}</td><td>{item.records_rejected}</td><td>{item.records_uncertain??0}</td><td>{item.retries}</td></tr>)}</tbody></table></div>}{detail.integration_metrics_json && integrationMetrics(detail.integration_metrics_json).some(item=>item.errors?.length) && <details><summary>Error summary</summary>{integrationMetrics(detail.integration_metrics_json).flatMap(item=>item.errors||[]).map((error,index)=><p key={index}>{error.code} · {error.count} records</p>)}</details>}<h3>Output batch</h3>{outputs.length ? outputs.map(output => <div className="studio-etl-output" key={output.output_node_id}><div><strong>{output.output_name}</strong><small>{output.row_count.toLocaleString('id-ID')} baris · Parquet</small></div>{output.output_version_id && onExplore && <button type="button" onClick={() => onExplore(output.output_version_id!)}>Lihat data ↗</button>}<details><summary>Kolom hasil</summary><div className="studio-etl-columns">{schemaColumns(output.schema_json).map(field => <span key={field.name}>{field.name} <small>{typeof field.type === 'string' ? field.type : JSON.stringify(field.type)}</small></span>)}</div></details></div>) : <p>{integrationMetrics(detail.integration_metrics_json||'[]').length ? 'Hasil dikirim ke destination eksternal; tidak dibuat Dataset atau Parquet permanen.' : 'Belum ada metadata output pada run ini.'}</p>}
    </div></div>}
  </section>;
}

function integrationMetrics(value:string): {records_read:number;records_transformed:number;records_written:number;records_rejected:number;records_failed?:number;records_uncertain?:number;retries:number;errors?:{code:string;count:number}[]}[] {
  try { const items=JSON.parse(value); return Array.isArray(items)?items.map(item=>item.metrics).filter(item=>item&&typeof item.records_written==='number'):[]; } catch { return []; }
}
