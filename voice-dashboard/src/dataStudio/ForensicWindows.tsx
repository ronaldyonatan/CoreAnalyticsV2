import { useEffect, useRef, useState } from 'react';
import { CalendarRange, CircleCheck, CircleAlert, Play, Clock3 } from 'lucide-react';

type Kind = 'weekly';
type Run = {
  stage: string; scheduled_for: string; updated_at: string; error_code: string | null;
  completed: number; total: number; source_rows: number; manual: boolean; via_dataset: boolean;
};
type Status = {
  supported: boolean; can_manage: boolean; enabled: boolean; busy: boolean;
  state: string; generation: number; grace_days: number; next_weekly?: string;
  latest: Partial<Record<Kind, Run>>;
};
const stages: Record<string,string> = {
  queued:'Dalam antrean', reading:'Mengambil data', merging:'Menggabungkan data di penyimpanan lokal',
  checking:'Memeriksa perubahan', pending:'Menunggu keputusan PIC', approved:'Disetujui',
  superseded:'Dilanjutkan pada pemeriksaan terbaru',
  rejected:'Perubahan ditolak', auto_approved:'Selesai', error:'Pemeriksaan gagal',
  failed:'Pembaruan gagal', cancelled:'Dibatalkan',
};
const messages: Record<string,string> = {
  WINDOW_BUSY:'Dataset sedang diproses. Periksa status pembaruan terakhir.',
  WINDOW_EMPTY_REQUIRES_REVIEW:'Sumber kosong. Data aktif dipertahankan.',
  WINDOW_REMOVALS_REQUIRE_REVIEW:'Ada baris lama yang tidak ditemukan. Periksa kelengkapan sumber.',
  WINDOW_DUPLICATE_KEY:'Identitas baris tidak unik. Periksa kunci dataset.',
  WINDOW_KEY_MOVED_ACROSS_BOUNDARY:'Ada transaksi yang berpindah periode. Periksa rentang data.',
  WINDOW_SCHEMA_MISMATCH:'Struktur kolom berubah. Periksa query sumber.',
  WINDOW_OUT_OF_RANGE:'Tanggal hasil query di luar periode yang diminta. Data aktif dipertahankan.',
  WINDOW_BASELINE_CHANGED:'Versi data aktif berubah. Periksa status dataset sebelum mencoba lagi.',
  WINDOW_NULL_KEY_OR_DATE:'Identitas baris atau tanggal kosong. Periksa data sumber.',
  WINDOW_ROW_COUNT_MISMATCH:'Jumlah baris hasil penggabungan tidak cocok. Data aktif dipertahankan.',
  WINDOW_READ_FAILED:'Sumber gagal dibaca. Periksa koneksi dan query.',
};
const stamp = (value:string) => new Intl.DateTimeFormat('id-ID', {
  timeZone:'Asia/Jakarta', day:'numeric', month:'short', year:'numeric', hour:'2-digit', minute:'2-digit',
}).format(new Date(value));
function periodLabel(run: Run) {
  const anchor = new Date(new Date(run.scheduled_for).getTime() + 7*3600*1000);
  if (run.completed===12) return 'Bulan berjalan';
  const month = new Date(Date.UTC(anchor.getUTCFullYear(),anchor.getUTCMonth()-12+run.completed,1));
  return month.toLocaleDateString('id-ID',{timeZone:'UTC',month:'long',year:'numeric'});
}

type Props = {
  url:string; generation:number; load:(url:string,body?:unknown)=>Promise<Status>;
  refresh:()=>void;
};
export default function ForensicWindows({url,generation,load,refresh}:Props) {
  const [data,setData]=useState<Status>();
  const [sending,setSending]=useState(false);
  const [error,setError]=useState('');
  const [actionError,setActionError]=useState('');
  const serial=useRef(0);
  const notify=useRef(refresh);
  useEffect(()=>{notify.current=refresh;},[refresh]);
  const active=data?.busy || data?.state==='checking';
  useEffect(()=>{
    let stopped=false;
    let timer:number;
    async function poll() {
      const token=++serial.current;
      try {
        const response=await load(url);
        if(stopped || serial.current!==token)return;
        setData(response);
        setError('');
        if(response.generation!==generation) notify.current();
      } catch {
        if(!stopped && serial.current===token)setError('Jadwal belum dapat dimuat. Sistem akan mencoba kembali.');
      } finally {
        if(!stopped) timer=window.setTimeout(poll,active?4000:20000);
      }
    }
    if(!sending) void poll();
    return ()=>{stopped=true;window.clearTimeout(timer);};
  },[url,generation,active,load,sending]);
  async function act(action:Kind|'enable'|'pause'){
    if(sending)return;
    ++serial.current;
    setSending(true); setActionError('');
    try { setData(await load(url,{action})); notify.current(); }
    catch(e){setActionError(messages[e instanceof Error?e.message:''] || 'Permintaan gagal. Periksa status jadwal.');}
    finally {setSending(false);}
  }
  if(!data)return error?<p role="alert">{error}</p>:null;
  if(!data.supported&&!data.enabled)return null;
  const run=data.latest.weekly;
  const next=data.next_weekly;
  const running=run && ['queued','reading','checking','merging'].includes(run.stage);
  const failed=run && ['failed','error','cancelled'].includes(run.stage);
  return <section className="fw-schedule" aria-label="Jadwal pembaruan dan pemeriksaan">
    <details className="fh-fold">
    <summary>Jadwal Forensics · 12 bulan terakhir
      <span data-tone={data.enabled?'ready':'attention'}>{data.enabled?'Aktif':'Dijeda'}</span>
      {run&&<span data-tone={failed?'error':running?'checking':''}>{stages[run.stage]||run.stage}</span>}
    </summary>
    <div className="fh-schedule-body">
    <header><div><h3>Jadwal Forensics <span data-on={data.enabled}>{data.enabled?'Aktif':'Dijeda'}</span></h3>
      <p>Waktu Indonesia Barat · {active?'Status diperbarui otomatis setiap 4 detik.':'Data di luar periode tetap tersimpan.'}</p></div>
      {data.can_manage && <button className="datasets-action" type="button" disabled={sending}
        onClick={()=>void act(data.enabled?'pause':'enable')}>{data.enabled?'Jeda jadwal':'Aktifkan jadwal'}</button>}</header>
    {(error || actionError) && <p role="alert">{error || actionError}</p>}
    <p>Atur jadwal penarikan sumber ke Parquet di Datasets → History. Jeda di sini hanya menghentikan pemeriksaan mingguan.</p>
    {data.state==='pending' && <p>Data terbaru tetap diperbarui. Hanya perubahan historis yang menunggu keputusan PIC. Periksa rincian terbaru sebelum menyetujui.</p>}
    {!data.supported && <p role="alert">Periksa akses ke sumber SQL Server sebelum menjalankan jadwal ini.</p>}
    <div className="fw-grid"><article>
        <div className="fw-title"><CalendarRange size={20}/><div><strong>12 bulan terakhir</strong>
          <p>Setiap Minggu · 02.00</p></div>
          {data.can_manage && <button type="button" className="datasets-action" disabled={sending||data.busy||!['ready','pending'].includes(data.state)||!data.supported}
            onClick={()=>void act('weekly')} aria-label="Jalankan pemeriksaan mingguan"><Play size={13}/> Jalankan</button>}</div>
        <p>12 bulan penuh, lalu bulan berjalan (13 periode).</p>
        {Number.isInteger(data.grace_days) && <p>{data.grace_days===0
          ? 'Jeda 0 hari. Transaksi baru hari ini masuk setelah pemeriksaan. Perubahan hingga kemarin perlu persetujuan PIC.'
          : `Jeda ${data.grace_days} hari. Perubahan sebelum H−${data.grace_days} perlu persetujuan PIC.`}</p>}
        <div className="fw-next"><Clock3 size={14}/>{next?'Berikutnya · '+stamp(next):'Belum dijadwalkan'}</div>
        <div className="fw-result" role="status" data-failed={failed}>
          {run?<><strong>{running?<span className="historical-status-spinner"/>:failed||run.stage==='pending'||run.stage==='rejected'?<CircleAlert size={16}/>:<CircleCheck size={16}/>}
            {stages[run.stage] || run.stage}{run.stage==='reading'?' · '+periodLabel(run):''}</strong>
            {running && <progress aria-label={stages[run.stage]} max={run.total} value={run.stage==='reading'?run.completed:undefined}/>}
            <p>{run.completed}/{run.total} periode dibaca · {run.source_rows.toLocaleString('id-ID')} baris dari sumber</p>
            <small>{run.manual?'Manual':'Jadwal Forensics'} · {stamp(run.updated_at)}</small>
            {failed && <p>{messages[run.error_code||''] || run.error_code || 'Periksa riwayat validasi.'}</p>}
          </>:<p>Belum ada pekerjaan.</p>}
        </div>
      </article>
    </div>
    </div></details>
  </section>;
}
