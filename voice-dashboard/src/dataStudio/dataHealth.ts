import type { Quality } from './DatasetQuality';
import { datasetKind, type CatalogDataset } from './datasetCatalog';
import { datasetRunTarget } from './datasetHistoryApi';
import { runTime, type StudioRun } from './studioRunState';
import type { Schedule } from './Scheduler';
import type { Pull } from './DatasetRefresh';
import type { ForensicDataset } from './DataForensics';

export type Job = StudioRun & {refresh?:Pull};
export type HealthSources = {
  items:CatalogDataset[];
  ingest?:Job[];
  pipelines?:Job[];
  schedules?:Schedule[];
  forensic?:ForensicDataset[];
  quality?:Quality[]|null;
  checked:number;
};
export type HealthStatus = 'failed'|'watch'|'running'|'ready'|'unknown';
export const graceMinutes = 15;
export const dropPercent = 20;
export const priority:HealthStatus[] = ['failed','watch','running','unknown','ready'];

export const healthEnabled = import.meta.env.VITE_STUDIO_HEALTH_CENTER==='YES_LOCAL_ONLY'
  && import.meta.env.VITE_STUDIO_PROVIDER==='postgres';

export async function readChecks(signal:AbortSignal):Promise<ForensicDataset[]> {
  const response=await fetch('/voice-api/api/studio/historical-validation/overview',{credentials:'include',cache:'no-store',signal});
  if(!response.ok) throw Error('UNAVAILABLE');
  const body=await response.json();
  if(!body.success || !Array.isArray(body.data?.datasets)) throw Error('UNAVAILABLE');
  return body.data.datasets;
}

function group<T>(rows:T[]|undefined, key:(row:T)=>string|undefined){
  const map = new Map<string,T[]>();
  for (const row of rows??[]){
    const id=key(row)?.toLowerCase();
    if (!id) continue;
    if (!map.has(id)) map.set(id,[]);
    map.get(id)!.push(row);
  }
  return map;
}
export function healthRows(source:HealthSources,en:boolean){
  const t=(id:string,english:string)=>en?english:id;
  const scans=group(source.quality??undefined,q=>q.id);
  const checks = group(source.forensic,r=>r.id);
  const schedules = group(source.schedules,r=>r.target_type+':'+r.target_id);
  const ingest=group(source.ingest,r=>r.dataset_id);
  const pipelines=group(source.pipelines,r=>r.pipeline_id);
  const cutoff=source.checked-graceMinutes*60_000;
  const rows=source.items.filter(d=>!d.archived).map(d=>{
    const kind=datasetKind(d);
    const target=datasetRunTarget(d);
    const id=d.dataset_id.toLowerCase();
    const quality=kind==='stored'?scans.get(id)?.[0]:undefined;
    const forensic=kind==='stored'?checks.get(id)?.[0]:undefined;
    const jobs=target ? [...((kind==='etl'?pipelines:ingest).get(target.id.toLowerCase())??[])]
      .sort((a,b)=>runTime(b.created_at)-runTime(a.created_at)) : [];
    const plans=target?schedules.get((target.type+':'+target.id).toLowerCase())??[]:[];
    const active=plans.filter(p=>p.enabled);
    const published=kind==='direct'?0:runTime(kind==='etl'?d.created_at:d.last_ingested_at);
    const latest=jobs[0];
    const status=kind==='stored' && !['RUNNING','QUEUED'].includes(latest?.status)
      ? d.refresh_status || latest?.status : latest?.status;
    const busy=['RUNNING','QUEUED'].includes(status||'');
    const findings:{status:HealthStatus;text:string}[]=[];
    function add(status:HealthStatus,text:string){findings.push({status,text})}
    if(kind==='direct'){
      if (d.storage_status==='INACTIVE') add('watch',t('Koneksi nonaktif','Connection inactive'));
      else add('unknown',t('Akses langsung, koneksi belum diuji','Live source, connection not tested'));
    }else{
      if (status==='FAILED') add('failed',kind==='etl'?t('Pipeline gagal','Pipeline failed'):t('Pembaruan gagal','Refresh failed'));
      if(status==='FAILED' && latest?.error_code?.endsWith('DUPLICATE_KEY'))
        add('failed',t('Kunci ganda pada penarikan terakhir','Duplicate keys in last pull'));
      if(kind==='stored' && source.quality===null)add('unknown',t('Hasil kualitas tidak dapat dimuat','Quality checks unavailable'));
      if(quality?.state==='error')add('watch',t('Pemeriksaan kualitas gagal. Periksa ulang.','Quality scan failed. Please retry.'));
      if(quality?.state==='queued')add('running',t('Menunggu pemeriksaan kualitas','Quality scan queued'));
      if(quality?.state==='scanning')add('running',t('Memeriksa duplikat dan nilai NULL','Checking duplicates and NULLs'));
      if(quality?.state==='done' && quality.result){
        const r=quality.result;
        if(r.groups)add('watch',quality.target.keys.length?t('Kunci ganda ditemukan','Duplicate keys found'):t('Baris identik ditemukan','Identical rows found'));
        if(r.null_keys)add('watch',t('Ada kunci bernilai NULL','NULL keys found'));
        if(r.null_dates)add('watch',t('Ada tanggal bernilai NULL','NULL dates found'));
        if(quality.max_days!=null && quality.age_days!=null && quality.age_days>quality.max_days)
          add('watch',t('Data terakhir '+quality.age_days+' hari lalu','Latest data is '+quality.age_days+' days old'));
      }
      if (forensic && ['error','setup_error'].includes(forensic.state)) add('failed',t('Pemeriksaan historis gagal','Historical check failed'));
      if (forensic?.state==='pending') add('watch',t('Menunggu keputusan PIC','Awaiting review'));
      if (forensic?.failed_today && !['error','setup_error'].includes(forensic.state)) add('watch',t('Ada kegagalan Forensics hari ini','Forensics failure today'));
      if (forensic && ['checking','setup_checking','setup_queued'].includes(forensic.state)) add('running',t('Pemeriksaan historis berlangsung','Checking history'));
      if (busy) add('running',status==='QUEUED'?t('Menunggu worker','Queued'):t('Pembaruan berlangsung','Refreshing'));
      if (status==='CANCELLED') add('watch',t('Pekerjaan dibatalkan','Run cancelled'));
      if (d.storage_status!=='READY' && !busy) add('watch',t('Data belum siap digunakan','No ready snapshot'));
      if (active.some(p=>runTime(p.next_run_at)>0 && runTime(p.next_run_at)<cutoff)) add('watch',t('Pemicu jadwal terlambat','Overdue trigger'));
      else if (active.some(p=>runTime(p.last_run_at)>published && runTime(p.last_run_at)<cutoff))
        add('watch',t('Belum terbit sejak jadwal terakhir','No publication since last trigger'));
      if (plans.length && !active.length) add('watch',t('Semua jadwal nonaktif','All schedules disabled'));
      if (d.storage_status==='READY' && d.row_count===0) add('watch',t('Data aktif kosong','Empty snapshot'));
      // prior_rows only counts the extracted window. Compare completed Parquet totals instead.
      if (kind==='stored' && published && d.storage_status==='READY' && d.row_count) {
        const [current,previous]=jobs.filter(j=>j.status==='SUCCEEDED' && runTime(j.finished_at)>0 && runTime(j.finished_at)<=published)
          .sort((a,b)=>runTime(b.finished_at)-runTime(a.finished_at));
        const prior=previous?.refresh?.parquet_rows;
        const comparable=[current,previous].every(j=>j?.refresh?.mode && j.refresh.mode!=='HISTORICAL'
          && (!j.refresh.decision || ['APPROVED','AUTO_APPROVED'].includes(j.refresh.decision)));
        if (comparable && runTime(current.finished_at)===published && current.refresh?.parquet_rows===d.row_count
            && prior && prior>0 && d.row_count<=prior*(1-dropPercent/100))
          add('watch',t('Jumlah baris turun ','Row count down ')+Math.round(100*(1-d.row_count/prior))+'%');
      }
      if (!published && d.storage_status==='READY') add('unknown',t('Waktu terbit tidak diketahui','Publication time unknown'));
      if (!(kind==='etl'?source.pipelines:source.ingest)) add('unknown',t('Riwayat tidak tersedia','Run history unavailable'));
      if (!findings.length) add('ready',!source.schedules?t('Jadwal belum dinilai','Schedule not assessed'):
        active.length?t('Data aktif tersedia','Snapshot available'):t('Tanpa jadwal yang terlihat','No visible schedule'));
    }
    findings.sort((a,b)=>priority.indexOf(a.status)-priority.indexOf(b.status));
    return {d,kind,target,id,plans,forensic,quality,jobs,published,findings,status:findings[0].status};
  });
  return rows.sort((a,b)=>priority.indexOf(a.status)-priority.indexOf(b.status)||a.d.dataset_name.localeCompare(b.d.dataset_name));
}
export type HealthRow=ReturnType<typeof healthRows>[number];
