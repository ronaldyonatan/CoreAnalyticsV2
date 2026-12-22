import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import HealthFolder from './HealthFolder';
import { Activity, AlertTriangle, ArrowUpRight, CheckCircle2, CircleHelp, ChevronLeft, ChevronRight, Database, LayoutDashboard, Search, XCircle } from 'lucide-react';
import { priority, readChecks, graceMinutes, dropPercent, type HealthRow, type HealthSources, type HealthStatus } from './dataHealth';
import { runTime } from './studioRunState';
import type { ScheduleTarget } from './Scheduler';
import { DatasetQuality, type OpenForensics } from './DatasetQuality';
import './data-health.css';

type Props = {en:boolean; onScheduler?:(target:ScheduleTarget)=>void; onForensics?:OpenForensics};
const icons = {failed:XCircle,watch:AlertTriangle,running:Activity,ready:CheckCircle2,unknown:CircleHelp};
export const healthStates = Object.keys(icons) as HealthStatus[];

function makeLabels(en:boolean){
  const t=(id:string,english:string)=>en?english:id;
  const locale=en?'en-GB':'id-ID';
  const dateFormat=new Intl.DateTimeFormat(locale,{timeZone:'Asia/Jakarta',day:'numeric',month:'short',year:'numeric',hour:'2-digit',minute:'2-digit'});
  function date(v?:string|number|null){
    const time=typeof v==='number'?v:runTime(v);
    return time?dateFormat.format(time):'—';
  }
  const number=(n?:number|null)=>n==null?'—':n.toLocaleString(locale);
  const status={all:t('Semua dataset','All datasets'),failed:t('Gagal','Failed'),watch:t('Perlu ditinjau','Review'),running:t('Diproses','Running'),ready:t('Tersedia','Available'),unknown:t('Belum dinilai','Unassessed')};
  const checks:Record<string,string>={
    ready:t('Aktif','Active'),pending:t('Menunggu PIC','Pending review'),unconfigured:t('Belum diatur','Not configured'),
    checking:t('Memeriksa','Checking'),error:t('Gagal','Failed'),setup_error:t('Aktivasi gagal','Setup failed'),
    setup_checking:t('Memeriksa data awal','Checking baseline'),setup_queued:t('Dalam antrean','Queued'),
  };
  return {t,date,number,status,checks};
}

const translations=[makeLabels(false),makeLabels(true)];
export const healthLabels=(en:boolean)=>translations[Number(en)];
function Detail({row,source,en,onForensics,onScheduler,refresh}:Props & {refresh:()=>void;row:HealthRow;source:HealthSources}){
  const {t,date,number,checks}=healthLabels(en);
  const {d,kind,plans,target,jobs,forensic,findings}=row;
  const jobLabels:Record<string,string>={RUNNING:t('Berjalan','Running'),QUEUED:t('Antre','Queued'),SUCCEEDED:t('Selesai','Completed'),FAILED:t('Gagal','Failed'),CANCELLED:t('Dibatalkan','Cancelled')};
  return <aside className="dhc-detail">
    <section><div className="dhc-kicker">{kind.toUpperCase()}　/　{t('Detail dataset','Dataset details')}</div>
    <h2 id="dhc-title">{d.dataset_name}</h2>
    {findings.map(f=>{const Icon=icons[f.status];return <p key={f.text} className="dhc-finding" data-health={f.status}><Icon size={16}/>{f.text}</p>})}
    <dl>
      <div><dt>{t('Pemilik','Owner')}</dt><dd>{d.owner_name||'—'}</dd></div>
      <div><dt>{kind==='etl'?'Pipeline':t('Koneksi','Connection')}</dt><dd>{d.connection_name||'—'}</dd></div>
      {kind!=='direct'&&<>
        <div><dt>{t('Data aktif terbit · WIB','Published · WIB')}</dt><dd>{date(row.published)}</dd></div>
        <div><dt>{t('Baris aktif','Published rows')}</dt><dd>{number(d.row_count)}</dd></div>
      </>}
    </dl>
    {kind==='direct'?<small>{t('Data dibaca saat digunakan. Pemantauan ini tidak menjalankan query ke sumber.','Read on demand. This monitor does not query the source.')}</small>:<>
      <h3>{t('Jadwal pembaruan','Refresh schedule')}</h3>
      {!onScheduler?<small>{t('Memerlukan akses Scheduler.','Scheduler permission required.')}</small>:
        !source.schedules?<small>{t('Jadwal tidak tersedia.','Schedule unavailable.')}</small>:
        !plans.length?<small>{t('Tidak ada jadwal yang terlihat.','No visible schedule.')}</small>:
        plans.map(s=><p key={s.schedule_id}>{s.schedule_name}<small>{s.enabled?t('Berikutnya','Next')+' · '+date(s.next_run_at)+' WIB':t('Nonaktif','Disabled')}</small></p>)}
      {kind==='stored'&&<>
        <h3>Data Forensics</h3>
        {forensic?<><p>{checks[forensic.state]||forensic.state} · {date(forensic.latest_check)}</p>
          {forensic.state==='pending'&&<small>{number(forensic.changes?.added)} {t('baru','added')} · {number(forensic.changes?.changed)} {t('berubah','changed')} · {number(forensic.changes?.removed)} {t('hilang','removed')}</small>}
          {onForensics&&<button onClick={()=>onForensics(forensic.id)}>{t('Buka Forensics','Open Forensics')} <ArrowUpRight size={15}/></button>}</>:
          <small>{onForensics?t('Hasil pemeriksaan tidak tersedia.','No check available.'):t('Memerlukan akses Data Forensics.','Data Forensics permission required.')}</small>}
      </>}
    </>}
    </section>
    {kind!=='direct'&&<section className="dhc-history">
      {kind==='stored'&&(row.quality?<DatasetQuality key={row.quality.checked_at} name={d.dataset_name} q={row.quality} refresh={refresh} en={en}
          apply={forensic?.can_configure&&['unconfigured','setup_error'].includes(forensic.state)?onForensics:undefined}/>:<div className="dhc-quality">
        <h3>{t('Kualitas data','Data quality')}</h3>
        <small>{t('Hasil belum tersedia. Pemeriksaan otomatis berlaku untuk pemilik dataset tersimpan yang sudah terbit tanpa pembatasan per baris.','Results unavailable. Automatic checks cover owners of published stored datasets without row restrictions.')}</small>
      </div>)}
      <h3>{kind==='etl'?t('Riwayat pipeline','Pipeline runs'):t('Riwayat pembaruan','Refresh history')}</h3>
      {!jobs.length&&<small>{(kind==='etl'&&!source.pipelines&&t('Riwayat ETL tidak tersedia.','ETL history unavailable.'))||d.refresh_error||t('Belum ada riwayat yang terlihat.','No visible runs.')}</small>}
      {jobs.slice(0,4).map(job=>{
        const start=runTime(job.started_at),end=runTime(job.finished_at);
        const pull=job.refresh;
        return <div className="dhc-job" key={job.run_id}>
          <div><span>{date(job.created_at)}</span><strong data-health={job.status==='FAILED'?'failed':job.status==='SUCCEEDED'?'ready':'running'}>{jobLabels[job.status]||job.status}</strong></div>
          <small>{[pull?.origin==='FORENSICS'?'Forensics':'',pull?.mode,pull?.days?pull.days+t(' hari',' days'):'',start&&end>=start?number(Math.round((end-start)/1000))+' s':'',job.error_code].filter(Boolean).join(' · ')}</small>
          {pull?.start&&<small>{pull.start} → {pull.end}</small>}
          {pull?.source_rows!=null&&<small>{t('Dari sumber','Extracted')} {number(pull.source_rows)} · Parquet {number(pull.parquet_rows)}</small>}
        </div>;
      })}
      {onScheduler&&target&&<button onClick={()=>onScheduler(target)}>{t('Buka riwayat Scheduler','Open scheduler history')} <ArrowUpRight size={15}/></button>}
    </section>}
  </aside>;
}

export function useHealthChecks(enabled:boolean, revision:number) {
  const [checks,setChecks]=useState<HealthSources['forensic']>();
  useEffect(()=>{
    if(!enabled)return;
    const controller=new AbortController();
    readChecks(controller.signal).then(rows=>{if(!controller.signal.aborted)setChecks(rows)})
      .catch(()=>{if(!controller.signal.aborted)setChecks(undefined)});
    return ()=>controller.abort();
  },[enabled,revision]);
  return enabled?checks:undefined;
}

export function HealthCell({row,en,open}:{row:HealthRow;en:boolean;open:()=>void}) {
  const Icon=icons[row.status];
  const label='Health Status · '+healthLabels(en).status[row.status];
  return <button type="button" className="dhc-cell" onClick={open} data-health={row.status} data-label={label}
    aria-haspopup="dialog" aria-label={row.d.dataset_name+' · '+label}
    aria-description={row.findings.map(f=>f.text).join(' · ')}>
    <Icon size={20} aria-hidden="true"/>
  </button>;
}

function HealthOverview({rows,en,select,checked}:{rows:HealthRow[];en:boolean;select:(id:string,button:HTMLButtonElement)=>void;checked:number}){
  const {t,status,date,number}=healthLabels(en);
  const [filter,setFilter]=useState<HealthStatus|'all'>('all');
  const [query,setQuery]=useState('');
  const [kind,setKind]=useState('');
  const term=query.trim().toLowerCase();
  const matches=rows.filter(r=>(filter==='all'||r.status===filter)&&(!kind||r.kind===kind)&&
    (!term||[r.d.dataset_name,r.d.owner_name,r.d.connection_name].some(value=>value?.toLowerCase().includes(term))));
  const counts={all:rows.length,failed:0,watch:0,running:0,unknown:0,ready:0};
  for(const row of rows)counts[row.status]++;
  return <section className="dhc-overview">
    <div className="dhc-heading">
      <div><h2>{t('Kesehatan dataset','Dataset health')}</h2>
        <small>{t('Semua dataset yang dapat Anda akses, diurutkan berdasarkan prioritas.','All datasets you can access, ordered by priority.')}</small>
      </div>
      <small>{t('Diperbarui','Updated')} · {date(checked)} WIB</small>
    </div>
    <div className="dhc-metrics" role="group" aria-label="Health Status">
      {(['all',...priority] as const).map(key=>{
        const Icon=key==='all'?Database:icons[key];
        return <button key={key} type="button" data-health={key} aria-pressed={key===filter}
          onClick={()=>setFilter(key===filter?'all':key)}>
          <span><Icon size={16}/>{status[key]}</span><b>{number(counts[key])}</b>
        </button>;
      })}
    </div>
    <div className="dhc-filters">
      <label><Search size={16}/><input type="search" value={query} aria-label={t('Cari dataset','Search datasets')}
        placeholder={t('Cari dataset, pemilik, atau koneksi','Search datasets, owners or connections')}
        onChange={e=>setQuery(e.target.value)}/></label>
      <select value={kind} aria-label={t('Jenis dataset','Dataset type')} onChange={e=>setKind(e.target.value)}>
        <option value="">{t('Semua jenis','All types')}</option>
        <option value="stored">Stored</option><option value="direct">Direct</option><option value="etl">ETL</option>
      </select>
      <small role="status">{number(matches.length)} / {number(rows.length)} dataset{en&&rows.length!==1?'s':''}</small>
    </div>
    <div className="dhc-list">
      <div className="dhc-grid dhc-columns"><span>Dataset</span><span>Status</span><span>{t('Temuan utama','Main finding')}</span><span>{t('Terbit · WIB','Published · WIB')}</span></div>
      {matches.map(r=>{
        const Icon=icons[r.status];
        const duplicates=r.quality?.result?.groups;
        return <button type="button" className="dhc-grid dhc-row" key={r.id} data-health={r.status} onClick={event=>select(r.id,event.currentTarget)}>
          <span><b>{r.d.dataset_name}</b><small>{r.kind.toUpperCase()}{r.d.owner_name&&' · '+r.d.owner_name}</small></span>
          <span className="dhc-pill"><Icon size={15}/>{status[r.status]}</span>
          <span>{r.findings[0].text}
            {!!duplicates?<small>{number(duplicates)} {t('kelompok duplikat','duplicate groups')}</small>:
              r.findings.length>1&&<small>+{r.findings.length-1} {t('temuan lain','more')}</small>}
          </span>
          <span data-published={r.kind!=='direct'&&r.published?'':undefined}>{r.kind==='direct'?t('Saat diakses','On demand'):date(r.published)}</span>
          <ChevronRight size={16}/>
        </button>;
      })}
      {!matches.length&&<p className="dhc-empty">{t('Tidak ada dataset yang cocok.','No matching datasets.')}</p>}
    </div>
  </section>;
}

export default function DataHealthCenter({initialId,rows,source,close,refresh,loading,...props}:Props & {
  initialId:string;rows:Map<string,HealthRow>;source:HealthSources;close:()=>void;refresh:()=>void;loading:boolean;
}){
  const {t,date}=healthLabels(props.en);
  const [selected,setSelected]=useState(initialId);
  const [visited,setVisited]=useState(!initialId);
  const row=rows.get(selected);
  const all=Array.from(rows.values());
  const scope=row?[row]:all;
  const stored=scope.some(item=>item.kind==='stored'),etl=scope.some(item=>item.kind==='etl');
  const missing=[stored&&!source.ingest&&'Ingest',etl&&!source.pipelines&&'ETL',
    stored&&source.quality===null&&t('Kualitas data','Data quality'),
    (stored||etl)&&props.onScheduler&&!source.schedules&&'Scheduler',stored&&props.onForensics&&!source.forensic&&'Forensics'].filter(Boolean);
  const back=useRef<HTMLButtonElement>(null);
  const lastRow=useRef<HTMLElement|null>(null);
  const overview=useRef<HTMLDivElement>(null);
  useLayoutEffect(()=>{
    if(row)back.current?.focus({preventScroll:true});
    else if(lastRow.current?.isConnected)lastRow.current.focus({preventScroll:true});
    else overview.current?.querySelector('button')?.focus({preventScroll:true});
  },[row?.id]);
  return <HealthFolder title="Data Health Center" className="dhc-center" en={props.en} close={close} refresh={refresh} loading={loading}>
    {!!missing.length&&<p role="alert">{t('Pemantauan sebagian. Tidak tersedia','Partial coverage. Unavailable')} · {missing.join(', ')}</p>}
    {(visited||!row)&&<div className="dhc-content" hidden={!!row} ref={overview}>
      <HealthOverview rows={all} en={props.en} checked={source.checked} select={(id,button)=>{
        lastRow.current=button;
        setSelected(id);
      }}/>
      <details><summary>{t('Cara membaca status','How to read the statuses')}</summary><Criteria en={props.en}/></details>
    </div>}
    {row&&<div className="dhc-content">
      <div className="dhc-switch">
        <button type="button" className="dhc-all" ref={back} onClick={()=>{setVisited(true);setSelected('')}}>
          {visited?<ChevronLeft size={16}/>:<LayoutDashboard size={16}/>}
          {visited?t('Kembali ke ringkasan','Back to overview'):t('Lihat semua','Show All')}
        </button>
        <small>{t('Diperbarui','Updated')} · {date(source.checked)} WIB</small>
      </div>
      <Detail {...props} refresh={refresh} row={row} source={source}/>
      <details><summary>{t('Cara membaca status','How to read the statuses')}</summary><Criteria en={props.en}/></details>
    </div>}
  </HealthFolder>;
}

function Criteria({en}:{en:boolean}){
  const {status,t}=healthLabels(en);
  const rules:Record<HealthStatus,string>={
    failed:t('Pembaruan, pipeline, aktivasi atau pemeriksaan Forensics gagal. Data yang terbit sebelumnya mungkin masih tersedia.','Refresh, pipeline, Forensics setup or historical check failed. Earlier published data may still be available.'),
    watch:t('Ada duplikat, kunci atau tanggal NULL, data terlalu lama, pemeriksaan kualitas gagal, atau jumlah baris turun minimal '+dropPercent+'% antara dua hasil Parquet lengkap yang sebanding. Termasuk data kosong, belum siap, koneksi nonaktif, semua jadwal dimatikan, keterlambatan, proses dibatalkan, kegagalan Forensics hari ini atau keputusan PIC tertunda.',
      'Duplicates, NULL keys or dates, stale data, a failed quality scan, or a drop of at least '+dropPercent+'% between comparable complete Parquet versions. Also covers empty or unavailable data, inactive connection, disabled or late schedules, cancellation, Forensics failure today or pending review.'),
    running:t('Pembaruan, pemeriksaan kualitas atau Forensics sedang antre atau berjalan.','A refresh, quality scan or historical check is queued or running.'),
    unknown:t('Akses langsung belum diuji, waktu terbit tidak diketahui, riwayat atau hasil kualitas gagal dimuat.','Direct access is untested, publication time is unknown, or history or quality results could not load.'),
    ready:t('Ada data aktif dan tidak ada peringatan dari pemeriksaan yang tersedia. Sebagian pemeriksaan mungkin belum diatur.','Data is published and available checks have no alerts. Some checks may still be unconfigured.'),
  };
  return <div className="dhc-rules">
    <p>{t('Jika ada beberapa temuan, status teratas dalam urutan ini tampil di katalog. Klik status untuk melihat semua temuan.','The first matching status in this list appears in the catalog. Select it to see every finding.')}</p>
    {priority.map(k=>{
      const Icon=icons[k];
      return <div key={k} data-health={k}><b><Icon size={16}/>{status[k]}</b><span>{rules[k]}</span></div>;
    })}
    <h3>{t('Apakah datanya terlambat?','Is the data late?')}</h3>
    <p>{t('Jadwal aktif ditandai jika pemicu terlambat atau belum ada hasil terbit lebih dari '+graceMinutes+' menit sejak jadwal dijalankan. Untuk mendeteksi isi yang tertinggal meski proses sukses, pilih kolom tanggal dan batas usia. Usia dihitung dari tanggal terbesar hingga hari ini di WIB.','An active schedule is flagged when its trigger is overdue or no data has been published after a trigger, with a '+graceMinutes+' minute grace period. To spot old content after a successful run, select a date column and age limit. Age uses the latest date and today in Jakarta.')}</p>
    <h3>{t('Apa yang disebut duplikat?','What counts as a duplicate?')}</h3>
    <p>{t('Setelah data STORED terbit, seluruh baris diperiksa di latar belakang. Tanpa kunci, semua kolom harus sama. Dengan kunci, cukup nilai kolom terpilih yang sama. Kunci yang muncul tiga kali dihitung sebagai satu grup dan dua baris berlebih. Baris dengan kunci NULL dihitung terpisah.','After a STORED snapshot is published, every row is checked in the background. Without a key, every column must match. With a key, only the selected fields must match. Three occurrences mean one group and two extra rows. NULL keys are counted separately.')}</p>
    <p>{t('Rekomendasi mengutamakan kunci pilihan Anda dan mencari tambahan dari kolom identitas hingga delapan kolom. Pencarian dibatasi. Hanya kombinasi yang unik tanpa NULL di seluruh data aktif yang ditampilkan. Konfirmasi tanggal dan PIC di Forensics sebelum aktivasi.','Recommendations prioritize your selected keys and try adding identifier columns up to eight fields. Search is bounded. Only keys verified unique and non-null across the entire snapshot are shown. Confirm the date and reviewer in Forensics before activation.')}</p>
    <p>{t('Pemilik dapat menguji kunci sebelum aktivasi Forensics. Misalnya, jika satu transaksi memiliki beberapa item, coba HealthcareID + TransactionNo + SequenceNo. Forensics aktif selalu menjadi acuan. Pemeriksaan ini tidak menghapus baris.','Owners can test keys before enabling Forensics. For transactions with multiple items, try HealthcareID + TransactionNo + SequenceNo. Active Forensics takes precedence. Checks never delete rows.')}</p>
  </div>;
}

export function HealthGuide({en,showAll}:{en:boolean;showAll:()=>void}){
  const [open,setOpen]=useState(false);
  const {t}=healthLabels(en);
  return <>
    <div className="dhc-actions">
      <button className="datasets-action" type="button" aria-haspopup="dialog" onClick={()=>setOpen(true)}>ⓘ Health Status</button>
      <button className="datasets-action dhc-all" type="button" aria-haspopup="dialog" onClick={showAll}>
        <LayoutDashboard size={14}/>{t('Lihat semua','Show All')}
      </button>
    </div>
    {open&&<HealthFolder className="dhc-guide" en={en} title={t('Panduan Health Status','Health Status guide')} close={()=>setOpen(false)}>
      <div className="dhc-content"><Criteria en={en}/></div>
    </HealthFolder>}
  </>;
}
