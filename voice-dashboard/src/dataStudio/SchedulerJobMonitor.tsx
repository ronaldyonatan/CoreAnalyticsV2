import { useStudioRuns } from './StudioRunStatus';
import { UniverseInspector, UniverseToolbar } from '../design-system/components/universe';
import type { ReactNode } from 'react';
import { useEffect, useMemo, useState } from 'react';
import { pipelineApi } from './pipelineMetadata';
import { storedJobsPath } from './studioRunState';
import { PullDetails, pullMode, pullPeriod, amount, datasetRefreshEnabled } from './DatasetRefresh';
import type { Pull } from './DatasetRefresh';
import type { ScheduleTarget } from './Scheduler';
import './scheduler-job-monitor.css';
import './studio-dense-tables.css';

export type MonitorSchedule = {
  schedule_id: string; schedule_name: string; target_type: 'STORED' | 'PIPELINE';
  target_id: string; target_name?: string; enabled: boolean;
};
export type SchedulerDispatchEvent = {
  event_id: string; schedule_id: string; schedule_name: string; target_name?: string;
  scheduled_at: string; status: string; result: string; attempt: number;
  run_id?: string | null; error_code?: string | null; finished_at?: string | null;
};
type Execution = {
  run_id: string; dataset_id?: string; pipeline_id?: string; pipeline_name?: string;
  status: string; created_at?: string | null; started_at?: string | null;
  finished_at?: string | null; error_code?: string | null;
  trigger_type?: string; trigger?: string; source?: string;
  provider?: 'native' | 'legacy' | 'snapshot';
  refresh?: Pull; version?: number; output_count?: number; row_count?: number; outputs_json?: string; storage_relative_path?: string;
};
type TimelineItem = {
  id: string; kind: 'STORED' | 'PIPELINE' | 'SCHEDULER_EVENT';
  targetKey: string; name: string; runId: string | null;
  createdAt: string | null; startedAt: string | null; finishedAt: string | null;
  status: string; trigger: string; errorCode: string | null;
  duration: string; raw: Execution | null;
};
const displayTime = (v?: string | null) => {
  if (!v) return '—';
  const timestamp = new Date(/(?:Z|[+-]\d\d:\d\d)$/.test(v) ? v : `${v}Z`);
  return Number.isFinite(timestamp.getTime())
    ? timestamp.toLocaleString('id-ID', { timeZone: 'Asia/Jakarta', dateStyle: 'medium', timeStyle: 'short' }) : '—';
};
const parseUtc = (v?: string | null): number => {
  if (!v) return NaN;
  return Date.parse(/(?:Z|[+-]\d\d:\d\d)$/.test(v) ? v : `${v}Z`);
};
function runDuration(job: Execution): string {
  const start = parseUtc(job.started_at);
  if (!Number.isFinite(start)) return '—';
  const end = parseUtc(job.finished_at) || (['QUEUED', 'RUNNING'].includes(job.status) ? Date.now() : NaN);
  if (!Number.isFinite(end) || end < start) return '—';
  const sec = Math.floor((end - start) / 1000);
  return sec < 60 ? `${sec} dtk` : `${Math.floor(sec / 60)}m ${sec % 60}d`;
}
const statuses: Record<string,string> = {QUEUED:'Antrean',RUNNING:'Berjalan',SUCCEEDED:'Selesai',FAILED:'Gagal',CANCELLED:'Dibatalkan',SKIPPED_BUSY:'Dilewati (sibuk)',SKIPPED_INVALID:'Target tidak valid'};
const targetKey = (type: string, id: string) => `${type}:${id.toLowerCase()}`;
function csrf() { const match = document.cookie.split('; ').find(s => s.startsWith('core_csrf=')); return match ? decodeURIComponent(match.slice(10)) : ''; }
async function storedApi<T>(runId: string, native: boolean, signal: AbortSignal): Promise<T> {
  const response = await fetch(`/voice-api/api/studio/${storedJobsPath(native)}/${encodeURIComponent(runId)}`, { credentials:'include', cache:'no-store', signal, headers:{'X-CSRF-Token':csrf()} });
  const result = await response.json().catch(() => null);
  if (!response.ok || result?.success !== true) throw Error(result?.code || 'STORED_HISTORY_UNAVAILABLE');
  return result.data as T;
}
function sourceLabel(job: Execution, scheduled: boolean): string {
  if (job.provider === 'snapshot') return 'Riwayat BEAM';
  const explicit = String(job.trigger_type || job.trigger || job.source || '').toUpperCase();
  if (['SCHEDULED','SCHEDULER','AUTO'].includes(explicit) || scheduled) return 'Scheduled';
  if (['MANUAL','USER'].includes(explicit)) return 'Manual';
  if (explicit === 'API') return 'API';
  return 'Manual / API*';
}

export default function SchedulerJobMonitor({ schedules, events, selected, onSelectTarget, onPreviewOutput, targetOnly = false, refreshKey = 0, actions }:{
  schedules: MonitorSchedule[]; events: SchedulerDispatchEvent[];
  selected: ScheduleTarget | null;
  onSelectTarget?: (target: ScheduleTarget | null) => void;
  onPreviewOutput?: (outputId:string)=>void;
  targetOnly?: boolean; refreshKey?: number; actions?: ReactNode;
}) {
  const storedLive=useStudioRuns('ingest',!(targetOnly&&selected?.type==='PIPELINE'));
  const pipelineLive=useStudioRuns('pipeline',!(targetOnly&&selected?.type==='STORED'));
  const stored=storedLive.jobs as Execution[],pipeline=pipelineLive.jobs as Execution[];
  const loading=storedLive.loading||pipelineLive.loading;
  const sourceErrors=[...(storedLive.error?['Riwayat STORED belum dapat diperbarui.']:[]),...(pipelineLive.error?['Riwayat ETL belum dapat diperbarui.']:[])];
  const [filter,setFilter] = useState('');
  const [statusFilter,setStatusFilter] = useState('ALL');
  const [triggerFilter,setTriggerFilter] = useState('ALL');
  const [selectedRun,setSelectedRun] = useState<TimelineItem | null>(null);
  const [detail,setDetail] = useState<Execution | null>(null);
  const [detailError,setDetailError] = useState('');
  const [detailBusy,setDetailBusy] = useState(false);
  useEffect(()=>{storedLive.refresh();pipelineLive.refresh();},[refreshKey,selected?.id,storedLive.refresh,pipelineLive.refresh]);
  const timeline = useMemo(() => {
    const byRun = new Map(events.filter(e => e.run_id).map(e => [String(e.run_id).toLowerCase(),e]));
    const scheduleById = new Map(schedules.map(s => [s.schedule_id.toLowerCase(), s]));
    const knownRuns = new Set<string>();
    const output:TimelineItem[] = [];
    for (const [kind,jobs] of [['STORED',stored],['PIPELINE',pipeline]] as const) {
      for (const job of jobs) {
        const id = String(job.run_id || '').toLowerCase();
        if (!id) continue;
        knownRuns.add(id);
        const event = byRun.get(id);
        const idForTarget = kind === 'STORED' ? job.dataset_id : job.pipeline_id;
        if (!idForTarget) continue;
        const schedule = schedules.find(s => s.target_type === kind && s.target_id.toLowerCase() === idForTarget.toLowerCase());
        output.push({
          id:`${kind}:${id}`,kind,targetKey:targetKey(kind,idForTarget),
          name:kind === 'STORED' ? (selected?.type === kind && selected.id.toLowerCase() === idForTarget.toLowerCase() ? selected.name : schedule?.target_name || schedule?.schedule_name || 'STORED Dataset') : (job.pipeline_name || schedule?.target_name || 'ETL Pipeline'),
          runId:job.run_id,createdAt:job.created_at||null,startedAt:job.started_at || null,finishedAt:job.finished_at || null,
          status:job.status,trigger:sourceLabel(job,Boolean(event)),errorCode:job.error_code || null,
          duration:runDuration(job),raw:job,
        });
      }
    }
    // Retain skipped scheduler events or events whose underlying job is older than the job-list window.
    for (const e of events) {
      if (e.run_id && knownRuns.has(e.run_id.toLowerCase())) continue;
      const schedule = scheduleById.get(e.schedule_id.toLowerCase());
      if (!schedule) continue;
      output.push({
        id:`EVENT:${e.event_id}`,kind:'SCHEDULER_EVENT',targetKey:targetKey(schedule.target_type,schedule.target_id),
        name:schedule.target_name || schedule.schedule_name,runId:e.run_id || null,
        createdAt:e.scheduled_at,startedAt:null,finishedAt:e.finished_at || null,status:e.status,
        trigger:'Scheduled',errorCode:e.error_code || null,duration:'—',raw:null,
      });
    }
    return output.sort((a,b) => (parseUtc(b.createdAt||b.startedAt) || 0) - (parseUtc(a.createdAt||a.startedAt) || 0));
  },[stored,pipeline,events,schedules,selected]);
  const filtered = useMemo(() => timeline.filter(j => {
    if (selected && j.targetKey !== targetKey(selected.type, selected.id)) return false;
    if (statusFilter !== 'ALL' && j.status !== statusFilter) return false;
    if (triggerFilter === 'SCHEDULED' && j.trigger !== 'Scheduled') return false;
    if (triggerFilter === 'OTHER' && j.trigger === 'Scheduled') return false;
    return `${j.name} ${j.runId||''} ${j.errorCode||''}`.toLowerCase().includes(filter.toLowerCase());
  }),[timeline,selected,statusFilter,triggerFilter,filter]);
  useEffect(() => {
    if (!selectedRun || !selectedRun.runId || selectedRun.kind === 'SCHEDULER_EVENT') {
      setDetail(null);setDetailError('');setDetailBusy(false);return;
    }
    const controller=new AbortController();
    setDetailBusy(true);setDetail(null);setDetailError('');
    const promise=selectedRun.kind==='STORED'
      ? storedApi<Execution>(selectedRun.runId,selectedRun.raw?.provider==='native',controller.signal)
      : pipelineApi<Execution>(`/jobs/${encodeURIComponent(selectedRun.runId)}`,undefined,controller.signal);
    promise.then(result=>{if(!controller.signal.aborted)setDetail(result);})
      .catch(err=>{if(!controller.signal.aborted)setDetailError(err instanceof Error?err.message:'JOB_DETAIL_UNAVAILABLE');})
      .finally(()=>{if(!controller.signal.aborted)setDetailBusy(false);});
    return ()=>controller.abort();
  },[selectedRun]);
  useEffect(()=>{if(!selectedRun)return;const close=(event:KeyboardEvent)=>{if(event.key==='Escape')setSelectedRun(null);};document.addEventListener('keydown',close);return()=>document.removeEventListener('keydown',close);},[selectedRun]);
  const showPull=datasetRefreshEnabled && selected?.type==='STORED' && (targetOnly || filtered.some(job=>job.raw?.refresh));
  const columns=showPull?9:11;
  // The live list keeps updating after the detail dialog has opened.
  const shownRun=(showPull && selectedRun && timeline.find(item=>item.id===selectedRun.id)) || selectedRun;
  const shownPull=showPull ? shownRun?.raw?.refresh ?? detail?.refresh : detail?.refresh;
  return <UniverseInspector className="ca-job-monitor" aria-label="Execution history">
    <UniverseToolbar className="ca-job-monitor-filters">
      <input value={filter} onChange={e=>setFilter(e.target.value)} aria-label="Cari run" placeholder="Cari job / Run ID…" />
      <select aria-label="Filter trigger" value={triggerFilter} onChange={e=>setTriggerFilter(e.target.value)}>
        <option value="ALL">Semua pemicu</option><option value="SCHEDULED">Scheduled</option><option value="OTHER">Manual / API</option>
      </select>
      <select aria-label="Filter status" value={statusFilter} onChange={e=>setStatusFilter(e.target.value)}>
        <option value="ALL">Semua status</option>{Object.keys(statuses).map(s=><option value={s} key={s}>{statuses[s]}</option>)}
      </select>
      {selected&&!targetOnly&&<span className="dense-table-target" title={selected.name}>{selected.name}</span>}
      <span className="dense-table-count">{loading?'Memuat…':`${filtered.length} run`}</span>
      {actions}
      {selected&&onSelectTarget&&!targetOnly&&<button type="button" onClick={()=>onSelectTarget(null)}>Semua target</button>}
      <button type="button" disabled={loading} onClick={()=>{storedLive.refresh();pipelineLive.refresh();}} aria-label="Muat ulang riwayat">↻</button>
    </UniverseToolbar>
    {sourceErrors.length>0 && <p className="ca-job-monitor-warning" role="status">{sourceErrors.join(' ')}</p>}
    <div className="studio-dense-table-wrap"><table className="studio-dense-table" aria-label="Riwayat eksekusi"><thead><tr>
      {showPull?<><th>Aksi</th><th>Mode / Periode</th><th>Baris sumber</th><th>Baris Parquet</th><th>Status</th><th>Pemicu</th><th>Mulai</th><th>Durasi</th><th>Error</th></>:
        <><th>Target</th><th>Jenis</th><th>Run ID</th><th>Pemicu</th><th>Antre</th><th>Mulai</th><th>Selesai</th><th>Durasi</th><th>Status</th><th>Error</th><th>Aksi</th></>}
    </tr></thead><tbody>
      {loading&&<tr><td colSpan={columns}>Memuat riwayat…</td></tr>}
      {!loading&&!filtered.length&&<tr><td colSpan={columns}>Belum ada eksekusi pada filter ini.</td></tr>}
      {!loading&&filtered.map(job=>{
        const pull=job.raw?.refresh;
        const action=<td><button type="button" onClick={()=>setSelectedRun(job)}>Detail</button></td>;
        const state=<td><span className={`ca-job-monitor-status ca-state-${job.status.toLowerCase()}`}>{statuses[job.status]||job.status}</span></td>;
        const trigger=<td title="Manual / API berarti backend tidak menyediakan pembeda pemicu yang pasti">{job.trigger}</td>;
        const error=<td title={job.errorCode||''}>{job.errorCode||'—'}</td>;
        return <tr key={job.id} className={selectedRun?.id===job.id?'is-selected':''}>
          {showPull?<>{action}
            <td>{pull?<div className="ds-pull-period">{pullMode(pull)}<small>{pullPeriod(pull)}</small></div>:'—'}</td>
            <td>{amount(pull?.source_rows)}</td><td>{amount(pull?.parquet_rows)}</td>
            {state}{trigger}<td>{displayTime(job.startedAt)}</td><td>{job.duration}</td>{error}
          </>:<>
            <td title={job.name}>{job.name}</td><td>{job.kind==='STORED'?'Dataset':job.kind==='PIPELINE'?'ETL':'Scheduler'}</td>
            <td className="dense-run-id" title={job.runId||''}>{job.runId||'—'}</td>{trigger}
            <td>{displayTime(job.createdAt)}</td><td>{displayTime(job.startedAt)}</td><td>{displayTime(job.finishedAt)}</td><td>{job.duration}</td>
            {state}{error}{action}
          </>}
        </tr>;
      })}
    </tbody></table></div>
    {shownRun && <div className="studio-dense-overlay" onClick={event=>{if(event.target===event.currentTarget)setSelectedRun(null);}}><section className="ca-job-monitor-detail studio-dense-dialog" role="dialog" aria-modal="true" aria-label="Detail eksekusi">
      <div className="ca-job-monitor-head"><h3>Run Detail</h3><button type="button" onClick={()=>setSelectedRun(null)}>Tutup</button></div>
      <dl>
        <dt>Target</dt><dd>{shownRun.name}</dd>
        <dt>Status</dt><dd>{statuses[shownRun.status]||shownRun.status}</dd>
        <dt>Pemicu</dt><dd>{shownRun.trigger}</dd>
        <dt>Run ID</dt><dd className="ca-job-monitor-run">{shownRun.runId||'—'}</dd>
        {showPull&&<><dt>Antre</dt><dd>{displayTime(shownRun.createdAt)}</dd></>}
        <dt>Mulai</dt><dd>{displayTime(shownRun.startedAt)}</dd>
        <dt>Selesai</dt><dd>{displayTime(shownRun.finishedAt)}</dd>
        <dt>Durasi</dt><dd>{shownRun.duration}</dd>
      </dl>
      {detailBusy && <p>Memuat detail eksekusi…</p>}
      {detailError && <p className="ca-job-monitor-warning" role="alert">{detailError}</p>}
      {detail && <>
        {datasetRefreshEnabled&&shownPull&&<PullDetails pull={shownPull} running={shownRun.status==='RUNNING'}/>}
        {typeof detail.version === 'number' && <p>Versi pipeline: v{detail.version}</p>}
        {typeof detail.output_count === 'number' && <p>Output: {detail.output_count}</p>}
        {typeof detail.row_count === 'number' && <p>Rows: {detail.row_count.toLocaleString('id-ID')}</p>}
        {(detail.error_code||shownRun.errorCode) && <p className="ca-job-monitor-error">Error: {detail.error_code||shownRun.errorCode}</p>}
        {detail.outputs_json && (()=>{
          let outputs: {output_version_id?:string;output_name?:string;row_count?:number;schema_json?:string}[]=[];
          try {const parsed:unknown=JSON.parse(detail.outputs_json);if(Array.isArray(parsed))outputs=parsed.filter(o=>o!==null&&typeof o==='object');} catch { /* metadata may not be available */ }
          return outputs.length>0 && <div className="ca-job-monitor-outputs"><strong>Output Parquet</strong>{outputs.map((o,i)=><div className="ca-job-monitor-output" key={o.output_version_id||i}>
            <span>{o.output_name||`Output ${i+1}`}{typeof o.row_count==='number'&&<small>{o.row_count.toLocaleString('id-ID')} baris</small>}</span>
            {o.output_version_id&&onPreviewOutput&&<button type="button" onClick={()=>onPreviewOutput(o.output_version_id!)}>Lihat data ↗</button>}
            {o.schema_json && <details><summary>Kolom hasil</summary><code>{(()=>{try{const v=JSON.parse(o.schema_json);return Array.isArray(v.fields)?v.fields.map((f:{name:string})=>f.name).join(', '):'—';}catch{return '—';}})()}</code></details>}
          </div>)}</div>;
        })()}
      </>}
      {shownRun.kind === 'SCHEDULER_EVENT' && <p>Ini adalah kejadian dispatcher Scheduler, bukan detail job worker.</p>}
    </section></div>}
  </UniverseInspector>;
}
