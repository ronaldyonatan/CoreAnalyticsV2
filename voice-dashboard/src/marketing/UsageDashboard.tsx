import {useEffect,useState} from 'react';
import {Activity,Database,HardDrive,RefreshCw,Users} from 'lucide-react';
import {tenantHeaders,tenantRoot} from './dedicated';
import './usage-dashboard.css';

type Metrics={
  members:number;activated:number;sessions:number;databaseBytes:number;parquetBytes:number|null;
  measuredAt:string;eaUpdated:string|null;
  history:{day:string;opens:number;people:number}[];
  jobs:Record<string,number>;objects:Record<string,number>;
};
type Props={slug:string;actor:string;name:string;t:(en:string,id:string)=>string};

export default function UsageDashboard({slug,actor,t,name}:Props){
  const [metrics,setMetrics]=useState<Metrics|null>(null);
  const [busy,setBusy]=useState(true);
  const [reload,setReload]=useState(0);
  const [days,setDays]=useState(7);
  useEffect(()=>{
    const controller=new AbortController();
    let pending=false;
    async function refresh(){
      if(pending||document.hidden)return;
      pending=true;
      setBusy(true);
      try{
        const response=await fetch(tenantRoot+'usage/'+encodeURIComponent(slug)+'/'+encodeURIComponent(actor),
          {headers:tenantHeaders,credentials:'same-origin',cache:'no-store',redirect:'error',signal:controller.signal});
        if(!response.ok)throw Error();
        const result=await response.json();
        if(!controller.signal.aborted)setMetrics(result);
      }catch{
        if(!controller.signal.aborted)setMetrics(null);
      }finally{
        pending=false;
        if(!controller.signal.aborted)setBusy(false);
      }
    }
    void refresh();
    const timer=window.setInterval(refresh,60000);
    document.addEventListener('visibilitychange',refresh);
    return ()=>{controller.abort();window.clearInterval(timer);document.removeEventListener('visibilitychange',refresh)};
  },[actor,slug,reload]);
  const locale=t('en-GB','id-ID');
  const stamp=(date:string)=>new Date(date).toLocaleString(locale,{timeZone:'Asia/Jakarta',day:'numeric',month:'short',hour:'2-digit',minute:'2-digit'})+' WIB';
  const bytes=(n:number|null)=>{
    if(n==null)return t('Unavailable','Tidak tersedia');
    const idx=n?Math.min(4,Math.floor(Math.log(n)/Math.log(1024))):0;
    return (n/1024**idx).toLocaleString(locale,{maximumFractionDigits:1})+' '+['B','KiB','MiB','GiB','TiB'][idx];
  };
  const history=metrics?.history.slice(-days)??[];
  const peak=Math.max(1,...history.map(x=>x.opens));
  const objects=[['DATASET',t('Datasets','Dataset')],['CHART',t('Charts','Grafik')],['DASHBOARD','Dashboard'],
    ['CONNECTION',t('Connections','Koneksi')],['PIPELINE','Pipeline'],['SCHEDULE',t('Schedules','Jadwal')]];
  const jobs=metrics?.jobs??{};
  const total=Object.values(jobs).reduce((a,b)=>a+b,0);
  const statuses:[string,number,string][]=[
    [t('Succeeded','Berhasil'),jobs.SUCCEEDED??0,'var(--core-primary)'],
    [t('Failed','Gagal'),jobs.FAILED??0,'#f07587'],
    [t('In progress or queued','Berjalan atau antre'),(jobs.RUNNING??0)+(jobs.QUEUED??0),'#dfad46'],
    [t('Cancelled','Dibatalkan'),jobs.CANCELLED??0,'var(--core-text-secondary)']];
  return <section className="pt-usage" aria-busy={busy}>
    <header><div><h2>{name}</h2>
      <small>{t('Updates every minute','Diperbarui setiap menit')}{metrics&&' · '+stamp(metrics.measuredAt)}</small></div>
      <button type="button" className="su-link" disabled={busy} onClick={()=>setReload(n=>n+1)}><RefreshCw size={15}/>{t('Refresh','Muat ulang')}</button></header>
    {!metrics?<p role="status">{busy?t('Loading…','Memuat…'):t('Could not load usage. Check access and retry.','Pemakaian tidak dapat dimuat. Periksa izin dan coba kembali.')}</p>:<>
      <div className="pt-usage-stats">
        <article><Users/><span>{t('Enabled accounts','Akun aktif')}</span><b>{metrics.members}</b>
          <small>{metrics.members-metrics.activated} {t('awaiting activation','belum aktivasi')}</small></article>
        <article><Activity/><span>{t('Valid sessions','Sesi berlaku')}</span><b>{metrics.sessions}</b>
          <small>{t('Excludes internal admin','Di luar admin internal')}</small></article>
        <article><Database/><span>PostgreSQL</span><b>{bytes(metrics.databaseBytes)}</b>
          <small>{t('Dedicated PT database','Database khusus PT')}</small></article>
        <article><HardDrive/><span>Parquet</span><b>{bytes(metrics.parquetBytes)}</b>
          <small>{t('Studio files, excludes audit','Berkas Studio, tanpa audit')}</small></article>
      </div>
      <div className="pt-usage-grid">
        <article>
          <header><h3>{t('Lobby visits','Kunjungan Lobby')}</h3>
            <div>{[7,30].map(n=><button type="button" key={n} aria-pressed={days===n} onClick={()=>setDays(n)}>{n} {t('days','hari')}</button>)}</div>
          </header>
          <div className="pt-bars" data-days={days}>
            {history.map(({day,opens,people},i)=>{
              const label=day.slice(8)+'/'+day.slice(5,7);
              return <div key={day} tabIndex={0} aria-label={label+' · '+opens+' '+t('visits','kunjungan')+' · '+people+' '+t('members','anggota')}><div style={{height:100*opens/peak+'%'}}>{days===7&&<strong>{opens}</strong>}</div>
                <span>{days===7||i===0||i===29||i%7===0&&i<28?label:''}</span>
                <small>{label} · {opens} {t('visits','kunjungan')} · {people} {t('members','anggota')}</small></div>;
            })}
          </div>
          <small>{t('Member visits include reloads. Dates follow Jakarta time.','Kunjungan anggota termasuk muat ulang. Tanggal mengikuti WIB.')}</small>
        </article>
        <article>
          <header><h3>{t('Studio jobs · 24h','Proses Studio · 24 jam')}</h3><b>{total}</b></header>
          <div className="pt-job-bar" aria-hidden>{total>0&&statuses.map(([key,count,color])=><i key={key} style={{width:count/total*100+'%',background:color}}/>)}</div>
          {statuses.map(([key,count,color])=><div className="pt-job" key={key}><i style={{background:color}}/>{key}<b>{count}</b></div>)}
          {!total&&<small>{t('No jobs submitted.','Belum ada proses baru.')}</small>}
        </article>
      </div>
      <article><header><h3>Data Studio</h3></header>
        <div className="pt-usage-objects">{objects.map(([key,label])=><div key={key}><span>{label}</span><b>{metrics.objects[key]??0}</b></div>)}</div>
      </article>
      <small>Enterprise Architecture · {metrics.eaUpdated?t('Last saved','Terakhir disimpan')+' '+stamp(metrics.eaUpdated):t('No saved work yet','Belum ada data tersimpan')}</small>
    </>}
  </section>;
}
