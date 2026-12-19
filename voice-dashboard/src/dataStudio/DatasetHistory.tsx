import { useStudioRuns } from './StudioRunStatus';
import { activeRun, currentRun } from './studioRunState';
import { useEffect, useMemo, useRef, useState } from 'react';
import DatasetRefresh, {datasetRefreshEnabled} from './DatasetRefresh';
import {isNativeStoredDataset} from './datasetCatalog';
import type { CatalogDataset } from './datasetCatalog';
import Scheduler, { schedulerApi } from './Scheduler';
import type { Schedule } from './Scheduler';
import SchedulerJobMonitor from './SchedulerJobMonitor';
import type { SchedulerDispatchEvent } from './SchedulerJobMonitor';
import { datasetRunTarget, enqueueDatasetRun } from './datasetHistoryApi';
import './dataset-history.css';

function date(value?: string | null) {
  if (!value) return '—';
  const timestamp = new Date(/(?:Z|[+-]\d\d:\d\d)$/.test(value) ? value : `${value}Z`);
  return Number.isFinite(timestamp.getTime()) ? timestamp.toLocaleString('id-ID', { timeZone: 'Asia/Jakarta', dateStyle: 'medium', timeStyle: 'short' }) : '—';
}
function frequency(schedule: Schedule) {
  if (schedule.frequency === 'INTERVAL') return `Setiap ${schedule.interval_minutes} menit`;
  const days = ['Sen', 'Sel', 'Rab', 'Kam', 'Jum', 'Sab', 'Min'];
  const weekly = days.filter((_, i) => ((schedule.week_days_mask ?? (1 << ((schedule.week_day || 1) - 1))) & (1 << i)) !== 0).join(', ');
  return `${schedule.frequency === 'DAILY' ? 'Harian' : schedule.frequency === 'WEEKLY' ? weekly : `Tanggal ${schedule.month_day}`} · ${schedule.time_of_day} WIB${schedule.repeat_minutes ? ` · ulang ${schedule.repeat_minutes} menit` : ''}`;
}
export default function DatasetHistory({ canSchedule, dataset, onNativeRefresh, refreshBusy }: { canSchedule?: boolean; dataset: CatalogDataset; onNativeRefresh?:()=>Promise<void>; refreshBusy?:boolean }) {
  const native=datasetRefreshEnabled && isNativeStoredDataset(dataset);
  const [refreshTab,setRefreshTab]=useState(false);
  const [configRevision,setConfigRevision]=useState(0);
  const target = useMemo(() => datasetRunTarget(dataset), [dataset]);
  const [schedules, setSchedules] = useState<Schedule[]>([]);
  const [events, setEvents] = useState<SchedulerDispatchEvent[]>([]);
  const [loading, setLoading] = useState(true);
  const [scheduleError, setScheduleError] = useState('');
  const [eventError, setEventError] = useState('');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const [editing, setEditing] = useState(false);
  const [revision, setRevision] = useState(0);
  const mutation = useRef<AbortController | null>(null);
  const submitting = useRef(false);
  useEffect(() => () => mutation.current?.abort(), []);
  useEffect(() => {
    if (!target || !canSchedule) { setLoading(false); return; }
    const controller = new AbortController(); setLoading(true);
    Promise.allSettled([schedulerApi<Schedule[]>('', undefined, controller.signal), schedulerApi<SchedulerDispatchEvent[]>('/history', undefined, controller.signal)]).then(([list, history]) => {
      if (controller.signal.aborted) return;
      if (list.status === 'fulfilled' && Array.isArray(list.value)) { setSchedules(list.value.filter(item => item.target_type === target.type && item.target_id.toLowerCase() === target.id.toLowerCase())); setScheduleError(''); }
      else { setSchedules([]); setScheduleError('Status jadwal belum dapat dimuat. Riwayat job tetap dapat diperiksa.'); }
      if (history.status === 'fulfilled' && Array.isArray(history.value)) { setEvents(history.value); setEventError(''); }
      else { setEvents([]); setEventError('Riwayat pemicu scheduler belum dapat dimuat.'); }
    }).finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [target, revision, canSchedule]);
  const liveRuns=useStudioRuns(target?.type==='PIPELINE'?'pipeline':'ingest');
  const running=!!target&&activeRun(currentRun(liveRuns.jobs,target.type==='PIPELINE'?'pipeline':'ingest',target.id));
  async function run() {
    if (!target || submitting.current || running) return;
    submitting.current = true; setBusy(true); setError(''); setNotice('');
    const controller = new AbortController(); mutation.current = controller;
    try {
      if(native){
        if(!onNativeRefresh || refreshBusy)return;
        await onNativeRefresh();
        if(!controller.signal.aborted){setNotice('Penarikan masuk antrean.');setRevision(value=>value+1);}
        return;
      }
      const result = await enqueueDatasetRun(target, controller.signal);
      if (!controller.signal.aborted) { setNotice(`Job masuk antrean ${target.type === 'STORED' ? 'worker STORED' : 'dispatcher ETL'}.${result.run_id ? ` Run ID: ${result.run_id}` : ''}`); setRevision(value => value + 1); }
    } catch (failure) { if (!controller.signal.aborted) setError(failure instanceof Error && failure.message === 'INGEST_ALREADY_PENDING' ? 'Dataset ini sudah memiliki job dalam antrean atau sedang berjalan.' : `Run belum berhasil: ${failure instanceof Error ? failure.message : 'DATASET_RUN_UNAVAILABLE'}`); }
    finally { submitting.current = false; if (!controller.signal.aborted) setBusy(false); }
  }
  async function toggle(schedule: Schedule) {
    if (submitting.current) return;
    submitting.current = true; setBusy(true); setError(''); setNotice('');
    const controller = new AbortController(); mutation.current = controller;
    try {
      await schedulerApi(`/${encodeURIComponent(schedule.schedule_id)}/toggle`, { enabled: !schedule.enabled }, controller.signal,schedule.provider==='native');
      if (!controller.signal.aborted) { setNotice(schedule.enabled ? 'Jadwal dijeda.' : 'Jadwal diaktifkan.'); setRevision(value => value + 1); }
    } catch (failure) { if (!controller.signal.aborted) setError(`Jadwal belum dapat diperbarui: ${failure instanceof Error ? failure.message : 'SCHEDULER_UPDATE_FAILED'}`); }
    finally { submitting.current = false; if (!controller.signal.aborted) setBusy(false); }
  }
  if (!target) return <section className="dataset-history" role="status"><h2>History</h2><p>{dataset.access_mode === 'DIRECT' ? 'Dataset DIRECT dibaca langsung dari sumber. Riwayat penarikan, jadwal, dan Run now tersedia untuk dataset STORED dan pipeline ETL.' : 'Identitas pipeline belum tersedia untuk menampilkan riwayat output ini.'}</p></section>;
  return <section className="dataset-history dataset-history-compact" aria-label="Riwayat dataset">
    {error&&<p role="alert">{error}</p>}{notice&&<p role="status">{notice}</p>}
    {scheduleError&&<p role="status">{scheduleError}</p>}{eventError&&<p role="status">{eventError}</p>}
    {native&&<DatasetRefresh key={dataset.dataset_id+configRevision} id={dataset.dataset_id} name={dataset.dataset_name}
      onEdit={canSchedule ? ()=>{setRefreshTab(true);setEditing(true);} : undefined}/>}
    {native&&schedules[0]&&<p className="dataset-history-note">
      <strong>{schedules[0].enabled?'Jadwal aktif':'Jadwal dijeda'}</strong> · {frequency(schedules[0])}
      {schedules[0].enabled&&schedules[0].next_run_at&&<> · Berikutnya {date(schedules[0].next_run_at)} WIB</>}
    </p>}
    <SchedulerJobMonitor schedules={schedules} events={events} selected={target} targetOnly refreshKey={revision} actions={<>
      <button type="button" disabled={busy||running||(native&&(!onNativeRefresh||refreshBusy))} onClick={()=>void run()}>{running?'◷ Job aktif':busy?'Mengirim…':'▶ Run now'}</button>
      {canSchedule && <button type="button" disabled={loading||busy||!!scheduleError} title={schedules[0]?`${frequency(schedules[0])} · Berikutnya ${date(schedules[0].next_run_at)}`:'Belum ada jadwal'} onClick={()=>{setRefreshTab(false);setEditing(true);}}>{schedules.length?'Edit jadwal':'+ Jadwal'}</button>}
      {schedules[0]&&<button type="button" disabled={busy} onClick={()=>void toggle(schedules[0])}>{schedules[0].enabled?'Jeda jadwal':'Aktifkan jadwal'}</button>}
    </>}/>
    {canSchedule&&editing&&<div className="datasets-schedule-overlay" onClick={event=>{if(event.target===event.currentTarget)setEditing(false);}}><div className="datasets-schedule-dialog" role="dialog" aria-modal="true" aria-label="Pengaturan jadwal dataset"><Scheduler target={target} initialRefresh={refreshTab} onRefreshSaved={()=>setConfigRevision(n=>n+1)} onClose={()=>setEditing(false)} onSaved={()=>{setRevision(value=>value+1);setNotice('Jadwal tersimpan.');}}/></div></div>}
  </section>;
}
