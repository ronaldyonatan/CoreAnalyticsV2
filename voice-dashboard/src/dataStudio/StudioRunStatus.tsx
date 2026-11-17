import { useSyncExternalStore } from 'react';
import { activeRun, currentRun, getRunStore, runLabels, runTime } from './studioRunState';
import type { RunKind, StudioRun } from './studioRunState';
import './studio-run-status.css';
const emptySnapshot={jobs:[],loading:false,error:'',checkedAt:0};
const noSubscribe=()=>()=>{};const emptyStatus=()=>emptySnapshot;const noRefresh=()=>{};
export function useStudioRuns(kind:RunKind,enabled=true){const store=getRunStore(kind);return {...useSyncExternalStore(enabled?store.subscribe:noSubscribe,enabled?store.getSnapshot:emptyStatus),refresh:enabled?store.refresh:noRefresh};}
export function RunStatusBadge({run}:{run?:StudioRun}){
 if(!run)return <span className="studio-run-badge">Belum dijalankan</span>;
 return <span className={`studio-run-badge is-${run.status.toLowerCase()}`}><span aria-hidden="true">{activeRun(run)?'◷':run.status==='SUCCEEDED'?'✓':run.status==='FAILED'?'×':'·'}</span>{runLabels[run.status]||run.status}</span>;
}
function elapsed(run:StudioRun){const start=runTime(run.started_at||run.created_at);if(!start)return '';const end=run.finished_at?runTime(run.finished_at):Date.now();const seconds=Math.max(0,Math.floor((end-start)/1000));return seconds<60?`${seconds} detik`:`${Math.floor(seconds/60)} menit ${seconds%60} detik`;}
export default function StudioRunStatus({kind,id,onDetails}:{kind:RunKind;id:string;onDetails?:()=>void}){
 const state=useStudioRuns(kind),run=currentRun(state.jobs,kind,id);
 if(!id)return null;
 return <div className="studio-run-status" role="status" aria-live="polite" aria-busy={activeRun(run)}>
  {state.error&&!run?<span>Status belum tersedia</span>:state.loading&&!run?<span>Memeriksa status…</span>:<RunStatusBadge run={run}/>}{run&&<><small>{elapsed(run)} · Run {run.run_id.slice(0,8)}</small>{run.status==='QUEUED'&&<small>Job sudah diterima; menunggu {kind==='pipeline'?'dispatcher ETL':'worker STORED'}.{Date.now()-runTime(run.created_at)>60000?' Antrean belum diambil; periksa layanan worker jika berlarut.':''}</small>}{run.status==='RUNNING'&&<small>Worker sedang memproses data. Status diperbarui otomatis.</small>}{run.status==='FAILED'&&<small>{run.error_code||'Periksa detail job untuk penyebab kegagalan.'}</small>}</>}
  {state.loading&&!run&&<small>Memeriksa status job…</small>}
  {state.error&&<small className="studio-run-stale">Status terbaru belum dapat dimuat. <button type="button" onClick={state.refresh}>Coba lagi</button></small>}
  {onDetails&&run&&<button type="button" onClick={onDetails}>Lihat detail run</button>}
 </div>;
}
