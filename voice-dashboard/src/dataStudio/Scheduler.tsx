import type { PipelineProvider } from './pipelineClient';
import './ownership-all-modules.css';
import OwnershipPicker from './OwnershipPicker';
import { UniverseToolbar, UniversePanel, UniverseFormSection, UniverseTable } from '../design-system/components/universe';
import { useEffect, useRef, useState } from 'react';
import { readNavigation, writeNavigation } from '../navigationSession';
import { isNativeStoredDataset, loadDatasetCatalog } from './datasetCatalog';
import type { CatalogDataset as Dataset } from './datasetCatalog';
import { pipelineApi } from './pipelineMetadata';
import { schedulerApi, nativeSchedulerTrial } from './schedulerClient';
import type { SchedulerCatalog } from './schedulerClient';
export { schedulerApi } from './schedulerClient';
import './scheduler.css';
import './studio-dense-tables.css';
import DatasetRefresh, { datasetRefreshEnabled } from './DatasetRefresh';
import SchedulerJobMonitor from './SchedulerJobMonitor';

type Frequency = 'INTERVAL' | 'DAILY' | 'WEEKLY' | 'MONTHLY';
export type Target = 'STORED' | 'PIPELINE';
export type ScheduleTarget = { type: Target; id: string; name: string };
export type Schedule = {
  provider?:PipelineProvider;
  schedule_id: string; schedule_name: string; target_type: Target; target_id: string;
  target_name?: string; pipeline_version: number|null; frequency: Frequency;
  interval_minutes: number|null; time_of_day: string|null; week_day: number|null;
  month_day: number|null; week_days_mask?:number|null; repeat_minutes?:number|null; enabled: boolean; next_run_at?: string|null; last_run_at?: string|null;
};
type History = {event_id:string;schedule_id:string;schedule_name:string;target_name?:string;scheduled_at:string;status:string;result:string;attempt:number;run_id?:string|null;error_code?:string|null;finished_at?:string|null};
type Pipeline = {pipeline_id:string;pipeline_name:string;version:number;provider?:PipelineProvider};
type Form = {
  schedule_id:string|null;schedule_name:string;target_type:Target;target_id:string;pipeline_version:number|null;
  frequency:Frequency;interval_minutes:number|null;time_of_day:string|null;week_day:number|null;month_day:number|null;week_days_mask:number|null;repeat_minutes:number|null;enabled:boolean;
};
const defaults = ():Form => ({schedule_id:null,schedule_name:'',target_type:'STORED',target_id:'',pipeline_version:null,
  frequency:'DAILY',interval_minutes:null,time_of_day:'07:00',week_day:null,month_day:null,week_days_mask:null,repeat_minutes:null,enabled:true});
/** Keep API-only fields out of POST Save (the backend rejects unexpected keys). */
function toForm(s:Schedule):Form {
  return {schedule_id:s.schedule_id,schedule_name:s.schedule_name,target_type:s.target_type,target_id:s.target_id,
    pipeline_version:s.pipeline_version,frequency:s.frequency,interval_minutes:s.interval_minutes,
    time_of_day:s.time_of_day,week_day:null,month_day:s.month_day,
    week_days_mask:s.frequency==='WEEKLY'?(s.week_days_mask??(1<<((s.week_day||1)-1))):null,
    repeat_minutes:s.repeat_minutes??null,enabled:Boolean(s.enabled)};
}
const days=['Senin','Selasa','Rabu','Kamis','Jumat','Sabtu','Minggu'];
function date(utc?: string|null) {
  if (!utc) return '—';
  const d=new Date(/(?:Z|[+-]\d\d:\d\d)$/.test(utc)?utc:utc+'Z');
  return Number.isNaN(d.getTime())?'—':d.toLocaleString('id-ID',{timeZone:'Asia/Jakarta',dateStyle:'medium',timeStyle:'short'});
}
function displayFrequency(s:Schedule) {
  if (s.frequency==='INTERVAL') return `Setiap ${s.interval_minutes} menit`;
  if (s.frequency==='DAILY') return `Harian · ${s.time_of_day} WIB${s.repeat_minutes?` · tiap ${s.repeat_minutes%60===0?`${s.repeat_minutes/60} jam`:`${s.repeat_minutes} menit`}`:''}`;
  if (s.frequency==='WEEKLY') return `${days.filter((_,i)=>((s.week_days_mask??(1<<((s.week_day||1)-1)))&(1<<i))!==0).map(d=>d.slice(0,3)).join(', ')} · ${s.time_of_day} WIB`;
  return `Tanggal ${s.month_day} · ${s.time_of_day} WIB`;
}

export default function Scheduler({target,focusTarget,onClose,onSaved,onPreviewDataset,userId,initialRefresh=false,onRefreshSaved}:{initialRefresh?:boolean;onRefreshSaved?:()=>void;target?:ScheduleTarget;focusTarget?:ScheduleTarget|null;onClose?:()=>void;onSaved?:()=>void;onPreviewDataset?:(id:string,parquet:boolean)=>void;userId?:string}) {
  const [restored] = useState(() => !target ? readNavigation<{view?:'schedules'|'history';selectedKey?:string|null;showForm?:boolean;scheduleId?:string}>('studio-scheduler',userId) : null);
  const restorePending = useRef(!!restored?.showForm && !!restored.scheduleId);
  const [schedules,setSchedules]=useState<Schedule[]>([]);
  const [history,setHistory]=useState<History[]>([]);
  const [datasets,setDatasets]=useState<Dataset[]>([]);
  const [pipelines,setPipelines]=useState<Pipeline[]>([]);
  const [view,setView]=useState<'schedules'|'history'>(focusTarget || restored?.view==='history' ? 'history':'schedules');
  const [selectedKey,setSelectedKey]=useState<string|null>(focusTarget ? `${focusTarget.type}:${focusTarget.id.toLowerCase()}` : restored?.selectedKey ?? null);
  const [query,setQuery]=useState('');
  const [typeFilter,setTypeFilter]=useState<'ALL'|'STORED'|'PIPELINE'>('ALL');
  const [stateFilter,setStateFilter]=useState<'ALL'|'ACTIVE'|'PAUSED'>('ALL');
  const [repeatUnit,setRepeatUnit]=useState<'hours'|'minutes'>('hours');
  const [form,setForm]=useState<Form>(()=>({...defaults(),target_type:target?.type||'STORED',target_id:target?.id||'',schedule_name:target?`${target.type==='PIPELINE'?'Jalankan':'Refresh'} ${target.name}`:''}));
  const [showForm,setShowForm]=useState(Boolean(target) || (!!restored?.showForm && !restored.scheduleId));
  const [refreshTab,setRefreshTab]=useState(initialRefresh);
  const [formDirty,setFormDirty]=useState(false);
  const [loading,setLoading]=useState(true);
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState('');
  const [notice,setNotice]=useState('');
  const [catalogNotices,setCatalogNotices]=useState<string[]>([]);
  const [reload,setReload]=useState(0);
  useEffect(() => {
    if(focusTarget){setView('history');setSelectedKey(`${focusTarget.type}:${focusTarget.id.toLowerCase()}`);}
  }, [focusTarget?.type, focusTarget?.id]);
  useEffect(()=>{
    const controller=new AbortController();
    setLoading(true);setError('');
    Promise.allSettled([
      schedulerApi<SchedulerCatalog<Schedule>>('',undefined,controller.signal),
      schedulerApi<SchedulerCatalog<History>>('/history',undefined,controller.signal),
      loadDatasetCatalog(controller.signal,nativeSchedulerTrial),
      pipelineApi<Pipeline[]>('',undefined,controller.signal),
    ]).then(([list,logs,ds,ps])=>{
      if(controller.signal.aborted)return;
      if(list.status==='fulfilled')setSchedules(list.value);
      else setError(list.reason instanceof Error?list.reason.message:'SCHEDULER_METADATA_UNAVAILABLE');
      if(target && list.status==='fulfilled') {
        const existing=list.value.find(item=>item.provider!=='snapshot' && item.target_type===target.type && item.target_id.toLowerCase()===target.id.toLowerCase());
        if(existing) { setForm(toForm(existing));setRepeatUnit(existing.repeat_minutes&&existing.repeat_minutes%60!==0?'minutes':'hours'); }
        else {
          const matched=ps.status==='fulfilled' && target.type==='PIPELINE' ? ps.value.find(item=>item.pipeline_id.toLowerCase()===target.id.toLowerCase()):undefined;
          setForm({...defaults(),target_type:target.type,target_id:target.id,schedule_name:`${target.type==='PIPELINE'?'Jalankan':'Refresh'} ${target.name}`,pipeline_version:matched?.version??null});
        }
      }
      if(logs.status==='fulfilled')setHistory(logs.value);
      setCatalogNotices([...(list.status==='fulfilled'?(list.value.notices||[]):[]),...(logs.status==='fulfilled'?(logs.value.notices||[]):[])]);
      if(ds.status==='fulfilled'){setDatasets(ds.value.items.filter(item=>item.access_mode==='STORED') as Dataset[]);}
      if(ps.status==='fulfilled')setPipelines(ps.value);
    }).finally(()=>{if(!controller.signal.aborted)setLoading(false);});
    return ()=>controller.abort();
  },[reload,target?.id,target?.type]);
  const nativeForm = nativeSchedulerTrial && (form.schedule_id
    ? schedules.find(item=>item.schedule_id===form.schedule_id)?.provider==='native'
    : form.target_type==='STORED'
      ? isNativeStoredDataset(datasets.find(item=>item.dataset_id.toLowerCase()===form.target_id.toLowerCase()))
      : pipelines.some(item=>item.provider==='native' && item.pipeline_id.toLowerCase()===form.target_id.toLowerCase()));
  const canSetRefresh=datasetRefreshEnabled && form.target_type==='STORED' && !!form.target_id && (nativeForm || (!!target && import.meta.env.VITE_STUDIO_PROVIDER==='postgres'));
  const showRefresh=canSetRefresh&&refreshTab;
  const timeLocked=canSetRefresh && !!form.schedule_id && schedules.some(s=>s.schedule_id===form.schedule_id && s.enabled);
  const choices=form.target_type==='STORED'
    ? datasets.map(d=>({id:d.dataset_id,name:d.dataset_name,version:null}))
    : pipelines.filter(p=>p.provider!=='snapshot').map(p=>({id:p.pipeline_id,name:p.pipeline_name,version:p.version}));
  const selected=choices.find(c=>c.id.toLowerCase()===form.target_id.toLowerCase());
  function change<K extends keyof Form>(key:K,value:Form[K]){setFormDirty(true);setForm(current=>({...current,[key]:value}));}
  function updateFrequency(value:Frequency){setFormDirty(true);setForm(current=>({...current,frequency:value,interval_minutes:value==='INTERVAL'?60:null,
    time_of_day:value==='INTERVAL'?null:(current.time_of_day||'07:00'),week_day:null,week_days_mask:value==='WEEKLY'?1:null,
    repeat_minutes:null,month_day:value==='MONTHLY'?1:null}));}
  function selectWeekDay(index:number){setFormDirty(true);setForm(current=>{
    const mask=(current.week_days_mask??(1<<((current.week_day||1)-1)))^(1<<index);
    return mask===0?current:{...current,week_day:null,week_days_mask:mask};
  });}

  function start(){setRefreshTab(false);setForm(defaults());setFormDirty(false);setShowForm(true);setNotice('');setError('');}
  function closeEditor(){setFormDirty(false);if(target)onClose?.();else setShowForm(false);}
  function edit(item:Schedule){setRefreshTab(false);if(item.provider==='native'&&item.enabled&&!(datasetRefreshEnabled&&item.target_type==='STORED')){setError('Jeda jadwal native sebelum mengubahnya.');return;}setForm(toForm(item));setFormDirty(false);setRepeatUnit(item.repeat_minutes&&item.repeat_minutes%60!==0?'minutes':'hours');setShowForm(true);setNotice('');setError('');}
  useEffect(()=>{if(!restorePending.current || loading)return;restorePending.current=false;const item=schedules.find(row=>row.schedule_id===restored?.scheduleId);if(item)edit(item);},[loading,schedules,restored]);
  useEffect(()=>{if(target || restorePending.current)return;writeNavigation('studio-scheduler',userId,{view,selectedKey,showForm,scheduleId:showForm ? form.schedule_id || undefined : undefined});},[target,userId,view,selectedKey,showForm,form.schedule_id]);
  useEffect(()=>{if(!showForm||!formDirty)return;const warn=(event:BeforeUnloadEvent)=>{event.preventDefault();event.returnValue='';};window.addEventListener('beforeunload',warn);return()=>window.removeEventListener('beforeunload',warn);},[showForm,formDirty]);
  useEffect(()=>{if(!showForm)return;const close=(event:KeyboardEvent)=>{if(event.key==='Escape'&&!busy)closeEditor();};document.addEventListener('keydown',close);return()=>document.removeEventListener('keydown',close);},[showForm,busy,target,onClose]);
  async function save(){
    if(timeLocked||!form.schedule_name.trim()||!form.target_id)return;
    setBusy(true);setError('');setNotice('');
    try {
      await schedulerApi('',{...form,enabled:nativeForm?false:form.enabled,week_day:null,pipeline_version:form.target_type==='PIPELINE'?(form.pipeline_version??selected?.version??null):null},undefined,nativeForm);
      setNotice(nativeForm?'Jadwal native tersimpan nonaktif. Aktifkan melalui daftar jadwal.':'Jadwal tersimpan. Scheduler service akan mengantrekan job pada waktu yang ditentukan.');
      setFormDirty(false);if(target){onSaved?.();onClose?.();}else{setShowForm(false);setReload(n=>n+1);}
    } catch(e){setError(e instanceof Error?e.message:'SCHEDULER_SAVE_FAILED');} finally{setBusy(false);}
  }
  async function toggle(s:Schedule){
    if (s.provider==='snapshot') return;
    setBusy(true);setError('');setNotice('');
    try{await schedulerApi('/'+s.schedule_id+'/toggle',{enabled:!s.enabled},undefined,s.provider==='native');setNotice(s.enabled?'Jadwal dijeda.':'Jadwal diaktifkan.');setReload(n=>n+1);}
    catch(e){
      const code=e instanceof Error?e.message:'SCHEDULER_UPDATE_FAILED';
      setError(code==='SCHEDULER_BEAM_HANDOFF_PENDING'
        ? 'Jadwal ini menunggu verifikasi bahwa jadwal asalnya di BEAM sudah dinonaktifkan.'
        : code==='PIPELINE_ARCHIVED' ? 'Pulihkan pipeline dari Arsip sebelum mengaktifkan jadwalnya.' : code);
    }finally{setBusy(false);}
  }
  const visibleSchedules=schedules.filter(item=>{
    const text=`${item.schedule_name} ${item.target_name||''} ${item.target_id} ${displayFrequency(item)}`.toLowerCase();
    return text.includes(query.trim().toLowerCase())&&(typeFilter==='ALL'||item.target_type===typeFilter)
      &&(stateFilter==='ALL'||(stateFilter==='ACTIVE'?item.enabled:!item.enabled));
  });
  return <section className={`ca-scheduler${target?' ca-scheduler-embedded':''}`} aria-label="Unified Scheduler">
    {!target&&<div className="studio-dense-toolbar"><h2>Scheduler</h2><button type="button" aria-pressed={view==='schedules'} onClick={()=>setView('schedules')}>Jadwal</button><button type="button" aria-pressed={view==='history'} onClick={()=>setView('history')}>Riwayat eksekusi</button><span className="dense-table-count">Waktu WIB</span><button type="button" disabled={busy||loading} onClick={()=>setReload(value=>value+1)} aria-label="Muat ulang jadwal">↻</button><button type="button" disabled={busy} onClick={start}>+ Jadwal baru</button></div>}
    {error&&<p className="ca-scheduler-message" role="alert">{error}</p>}
    {notice&&<p className="ca-scheduler-message" role="status">{notice}</p>}
    {catalogNotices.map(item=><p key={item} className="ca-scheduler-message" role="status">{item}</p>)}
    {showForm&&<div className={!target?'studio-dense-overlay':undefined} onClick={event=>{if(!target&&!busy&&event.target===event.currentTarget)closeEditor();}}><UniversePanel className={'ca-scheduler-form'+(!target?' studio-dense-dialog':'')} role={target?'group':'dialog'} aria-modal={target?undefined:true} aria-label="Pengaturan jadwal">
      <div className="ca-scheduler-form-heading"><h3>{form.schedule_id?'Edit jadwal':'Jadwal baru'}</h3><button type="button" disabled={busy} onClick={closeEditor}>Tutup</button></div>
      {canSetRefresh && <div className="ds-pull-tabs">
        <button type="button" disabled={busy} aria-pressed={!refreshTab} onClick={()=>setRefreshTab(false)}>Jadwal</button>
        <button type="button" disabled={busy} aria-pressed={refreshTab} onClick={()=>setRefreshTab(true)}>Penarikan data</button>
      </div>}
      {showRefresh ? <DatasetRefresh key={form.target_id} id={form.target_id} name={target?.name||choices.find(c=>c.id===form.target_id)?.name||form.schedule_name} onBusy={setBusy} onSaved={onRefreshSaved}/> : <>
      {timeLocked && <p className="ca-scheduler-note">Jadwal aktif. Jeda jadwal untuk mengubah waktunya. Pengaturan penarikan data tetap bisa diubah.</p>}
      <fieldset className="ds-schedule-time" disabled={timeLocked}>
      <UniverseFormSection className="ca-scheduler-fields">
        <label>Nama jadwal<input maxLength={150} value={form.schedule_name} placeholder="Contoh: Finance setiap pagi" onChange={e=>change('schedule_name',e.target.value)}/></label>
        {!target && <label>Jenis pekerjaan<select value={form.target_type} disabled={Boolean(form.schedule_id)} onChange={e=>setForm({...defaults(),schedule_name:form.schedule_name,target_type:e.target.value as Target})}><option value="STORED">Refresh STORED Dataset</option><option value="PIPELINE">Jalankan ETL Pipeline</option></select></label>}
        {!target && <label>Target<select value={form.target_id} disabled={Boolean(form.schedule_id)} onChange={e=>{const found=choices.find(c=>c.id===e.target.value);const prior=schedules.find(item=>item.provider!=='snapshot' && item.target_type===form.target_type && item.target_id.toLowerCase()===e.target.value.toLowerCase());if(prior){setForm(toForm(prior));}else{setForm(p=>({...p,schedule_id:null,target_id:e.target.value,pipeline_version:found?.version??null}));}}}><option value="">Pilih target…</option>{choices.map(c=><option key={c.id} value={c.id}>{c.name}{c.version?` · v${c.version}`:''}</option>)}</select></label>}
        {target && <div className="ca-scheduler-target"><strong>{target.name}</strong><small>{target.type==='PIPELINE'?'Jalankan pipeline ETL (seluruh output menggunakan jadwal yang sama)':'Refresh dataset sumber ke Parquet'}</small></div>}
        <label>Frekuensi<select value={form.frequency} onChange={e=>updateFrequency(e.target.value as Frequency)}><option value="INTERVAL">Interval</option><option value="DAILY">Harian</option><option value="WEEKLY">Mingguan</option><option value="MONTHLY">Bulanan</option></select></label>
        {form.frequency==='INTERVAL'?<label>Interval (menit)<input type="number" min={5} max={10080} value={form.interval_minutes??60} onChange={e=>change('interval_minutes',Number(e.target.value))}/></label>:<label>Jam (WIB)<input type="time" value={form.time_of_day||'07:00'} onChange={e=>change('time_of_day',e.target.value)}/></label>}
        {form.frequency==='WEEKLY'&&<fieldset className="ca-weekdays"><legend>Jadwal mingguan — pilih beberapa hari</legend><div className="ca-weekday-grid">{days.map((day,i)=><label key={day} className={((form.week_days_mask??1)&(1<<i))?'is-active':''}><input type="checkbox" checked={Boolean((form.week_days_mask??1)&(1<<i))} onChange={()=>selectWeekDay(i)}/>{day.slice(0,3)}</label>)}</div><small>Minimal satu hari dipilih. Waktu berlaku untuk setiap hari yang dipilih.</small></fieldset>}
        {form.frequency==='DAILY'&&<fieldset className="ca-repeat-daily"><legend>Pengulangan dalam satu hari (opsional)</legend><label className="ca-scheduler-check"><input type="checkbox" checked={form.repeat_minutes!==null} onChange={e=>change('repeat_minutes',e.target.checked?60:null)}/> Ulangi beberapa kali setiap hari</label>{form.repeat_minutes!==null&&<div className="ca-repeat-line"><span>Setiap</span><input type="number" min={repeatUnit==='hours'?1:5} max={repeatUnit==='hours'?24:1440} step={1} value={repeatUnit==='hours'?form.repeat_minutes/60:form.repeat_minutes} onChange={e=>{const v=Number(e.target.value);change('repeat_minutes',repeatUnit==='hours'?v*60:v);}}/><select aria-label="Satuan pengulangan" value={repeatUnit} onChange={e=>{const unit=e.target.value as 'hours'|'minutes';setRepeatUnit(unit);change('repeat_minutes',unit==='hours'?60:30);}}><option value="hours">jam</option><option value="minutes">menit</option></select></div>}<small>Dimulai pukul {form.time_of_day||'07:00'} WIB, diulang sampai akhir hari; hari berikutnya dimulai dari jam yang sama. Minimal 5 menit.</small></fieldset>}
        {form.frequency==='MONTHLY'&&<label>Tanggal<select value={form.month_day||1} onChange={e=>change('month_day',Number(e.target.value))}>{Array.from({length:31},(_,i)=><option key={i+1} value={i+1}>{i+1}</option>)}</select><small>Jika tanggal tidak ada, gunakan hari terakhir bulan.</small></label>}
        <label className="ca-scheduler-check"><input type="checkbox" checked={nativeForm?false:form.enabled} disabled={nativeForm} onChange={e=>change('enabled',e.target.checked)}/> Aktifkan jadwal{nativeForm?' setelah disimpan melalui daftar jadwal':''}</label>
      </UniverseFormSection>
      </fieldset>
      <div className="ca-scheduler-form-actions"><button type="button" disabled={busy} onClick={closeEditor}>Batal</button><button type="button" className="ca-scheduler-primary" disabled={busy||timeLocked||loading||Boolean(error)||!form.schedule_name.trim()||!form.target_id||(form.target_type==='PIPELINE'&&!form.pipeline_version)} onClick={()=>void save()}>{busy?'Menyimpan…':'Simpan jadwal'}</button></div>
      {target?.type==='PIPELINE'&&!form.pipeline_version&&!loading&&<p className="ca-scheduler-message" role="alert">Pipeline tidak ditemukan atau belum memiliki versi tersimpan yang bisa dijalankan.</p>}
      <p className="ca-scheduler-note">{canSetRefresh?'Waktu menggunakan WIB. Atur mode Full atau Incremental pada tab Penarikan data.':'Pipeline menggunakan versi tersimpan. Seluruh output ETL mengikuti satu jadwal pipeline. Waktu WIB (UTC+07:00).'}</p>
      </>}
    </UniversePanel></div>}
    {!target && view==='schedules' && <>
      <UniverseToolbar className="u-dataset-filters ca-scheduler-filters">
        <label className="ca-scheduler-search"><span className="ca-scheduler-sr-only">Cari jadwal atau target</span>
          <input type="search" value={query} onChange={e=>setQuery(e.target.value)} placeholder="⌕ Cari jadwal, dataset, atau pipeline…"/>
        </label>
        <label className="ca-scheduler-filter"><span className="ca-scheduler-sr-only">Jenis pekerjaan</span>
          <select value={typeFilter} onChange={e=>setTypeFilter(e.target.value as typeof typeFilter)}><option value="ALL">Semua jenis</option><option value="STORED">STORED Dataset</option><option value="PIPELINE">ETL Pipeline</option></select>
        </label>
        <label className="ca-scheduler-filter"><span className="ca-scheduler-sr-only">Filter status jadwal</span>
          <select value={stateFilter} onChange={e=>setStateFilter(e.target.value as typeof stateFilter)}><option value="ALL">Semua status</option><option value="ACTIVE">Aktif</option><option value="PAUSED">Dijeda</option></select>
        </label>
        {selectedKey&&<button type="button" className="u-dataset-action ca-scheduler-clear" onClick={()=>setSelectedKey(null)}>Tampilkan semua</button>}
      </UniverseToolbar>
      <div className="studio-dense-table-wrap"><UniverseTable className="studio-dense-table" aria-label="Daftar jadwal"><thead><tr><th>Nama jadwal</th><th>Jenis</th><th>Target</th><th>Versi</th><th>Frekuensi (WIB)</th><th>Status</th><th>Berikutnya</th><th>Terakhir</th><th>Akses</th><th>Aksi</th></tr></thead><tbody>
        {loading&&<tr><td colSpan={10}>Memuat jadwal…</td></tr>}
        {!loading&&!visibleSchedules.length&&<tr><td colSpan={10}>Belum ada jadwal pada filter ini. Klik Jadwal baru untuk menambahkan.</td></tr>}
        {!loading&&visibleSchedules.map(schedule=><tr key={schedule.schedule_id}>
          <td title={schedule.schedule_name}>{schedule.schedule_name}</td><td>{schedule.target_type==='STORED'?'Dataset':'ETL Pipeline'}</td><td title={schedule.target_name||schedule.target_id}>{schedule.target_name||schedule.target_id}</td>
          <td>{schedule.pipeline_version?`v${schedule.pipeline_version}`:'—'}</td><td>{displayFrequency(schedule)}</td><td>{schedule.provider==='snapshot'?'Snapshot':schedule.enabled?'Aktif':'Dijeda'}</td><td>{schedule.enabled?date(schedule.next_run_at):'—'}</td><td>{date(schedule.last_run_at)}</td>
          <td>{schedule.provider!=='native' && schedule.provider!=='snapshot' && <OwnershipPicker objectType="SCHEDULE" objectId={schedule.schedule_id}/>}</td><td className="dense-table-actions">{schedule.provider==='snapshot' ? 'Hanya baca' : <><button type="button" disabled={busy} onClick={()=>edit(schedule)}>Edit</button><button type="button" disabled={busy} onClick={()=>void toggle(schedule)}>{schedule.enabled?'Jeda':'Aktifkan'}</button><button type="button" onClick={()=>{setSelectedKey(`${schedule.target_type}:${schedule.target_id.toLowerCase()}`);setView('history');}}>Riwayat</button>{schedule.target_type==='STORED'&&onPreviewDataset&&<button type="button" disabled={datasets.find(item=>item.dataset_id.toLowerCase()===schedule.target_id.toLowerCase())?.storage_status!=='READY'} onClick={()=>onPreviewDataset(schedule.target_id,false)}>Data</button>}</>}</td>
        </tr>)}
      </tbody></UniverseTable></div>
    </>}
    {!target&&view==='history'&&<>
      <section className="ca-scheduler-history-area" aria-label="Riwayat eksekusi">
        <SchedulerJobMonitor schedules={schedules} events={history} selected={(()=>{
          if(!selectedKey)return null;
          const s=schedules.find(item=>`${item.target_type}:${item.target_id.toLowerCase()}`===selectedKey);
          if(s)return {type:s.target_type,id:s.target_id,name:s.target_name||s.schedule_name};
          if(focusTarget && `${focusTarget.type}:${focusTarget.id.toLowerCase()}`===selectedKey)return focusTarget;
          return null;
        })()} onSelectTarget={value=>setSelectedKey(value?`${value.type}:${value.id.toLowerCase()}`:null)} onPreviewOutput={onPreviewDataset ? id=>onPreviewDataset(id,true) : undefined}/>
      </section>
    </>}


  </section>;
}
