import {briefingDataEnabled} from '../data/briefingData';
import {useEffect,useEffectEvent,useState} from 'react';
import {annualReport,loadPublic,publicPeriods,publicRows,type PublicFeed,type VolumeRow} from '../data/lasikPublic';
import {fmt} from '../data/briefingPeers';
import {cities} from '../data/lasik';
import {loadPatients,patientPeriods,patientMix,localRows,patientStory,type PatientDrafts,type PatientRow} from '../data/lasikPatients';

const number=(v?:number)=>v==null?'—':v.toLocaleString('id-ID');
const sign=(n:number)=>(n>0?'+':'')+fmt(n);
const tone=(n:number)=>n>0?'gain':n<0?'loss':'neutral';
const clock=(s:string)=>new Date(s).toLocaleString('id-ID',{timeZone:'Asia/Jakarta',dateStyle:'medium',timeStyle:'short'})+' WIB';
function ScanStatus({feed,focus}:{feed?:PublicFeed;focus:number}){
  const city=cities[focus-1];
  if(!feed)return <small role="status">Status pemantauan publik tidak tersedia. Data acuan JEC tetap dapat dibuka.</small>;
  const states={error:'Tidak terbaca',partial:'Sebagian terbaca',conflict:'Angka berbeda',checked:'Diperiksa'};
  const sources=feed.sources.filter(s=>!city||s.provider==='JEC'||city.peers.some(p=>p.name===s.provider));
  return <details className="ls-sources"><summary>Sumber publik · {clock(feed.checkedAt)}</summary>
    {sources.map(s=><small className="ls-choice" key={s.provider}><a href={s.url} target="_blank" rel="noreferrer">{s.provider} ↗</a>
      <span>{states[s.status]} · {s.pages} halaman</span></small>)}
    <small>Pemeriksaan tiap 12 jam pada halaman resmi terpilih. Tautan per tahun menunjukkan sumber angka yang dipakai. {Date.now()>Date.parse(feed.nextCheck)+3600000?'Pemeriksaan berikutnya terlambat.':''}</small>
  </details>;
}

type Props={focus:number;site?:string;end:string;read:(text:string)=>void;eyes?:boolean};
export function LasikPatients(props:Props){
  const [feed,setFeed]=useState<PublicFeed>();
  const [ready,setReady]=useState(false);
  const [revision,setRevision]=useState(0);
  const [unit,setUnit]=useState<'patients'|'eyes'>();
  useEffect(()=>{
    const controller=new AbortController();
    loadPublic(controller.signal).then(f=>{if(!controller.signal.aborted)setFeed(f);})
      .catch(()=>{if(!controller.signal.aborted)setFeed(undefined);})
      .finally(()=>{if(!controller.signal.aborted)setReady(true);});
    return ()=>controller.abort();
  },[revision]);
  if(!ready)return <p role="status">Memeriksa data publik LASIK…</p>;
  const periods=publicPeriods(feed,props.focus,props.end);
  return <VolumeView {...props} unit={unit} setUnit={setUnit} periods={periods} end={periods.patients} feed={feed}
    reload={()=>{setReady(false);setRevision(n=>n+1);}}/>;
}

function VolumeView({focus,site,end,read,feed,eyes:requested,reload,periods,unit,setUnit}:Props&{unit?:'patients'|'eyes';setUnit:(value:'eyes'|'patients')=>void;feed?:PublicFeed;reload:()=>void;periods:ReturnType<typeof publicPeriods>}){
  const city=cities[focus-1];
  const [data,setData]=useState<PatientRow[]>([]);
  const patientPublic=publicRows(feed,focus,'patients',end);
  const publicJEC=patientPublic[0].sources?.length===2;
  const usePublic=publicJEC&&patientPublic.some(r=>r.peer&&r.sources?.length===2);
  const skipInternal=usePublic||unit==='eyes'||!!requested&&!unit;
  const [loading,setLoading]=useState(!skipInternal);
  const [error,setError]=useState('');
  const [drafts,setDrafts]=useState<PatientDrafts>({});
  useEffect(()=>{
    const controller=new AbortController();
    if(skipInternal){setLoading(false);return;}
    setLoading(true);setError('');setData([]);
    loadPatients(end,controller.signal).then(rows=>{
      if(!controller.signal.aborted)setData(rows);
    }).catch(e=>{
      if(controller.signal.aborted)return;
      setError(e.message==='access'?'Periksa sesi dan izin Data Studio.':
        e.message==='dataset'?'DailyTrackingQuery belum siap atau tidak dapat dipilih secara unik.':
        e.message==='identity'?'Nama fasilitas berubah atau ID fasilitas kosong. Periksa pemetaan cabang.':
        'Data pasien belum dapat dimuat lengkap. Periksa kolom DailyTrackingQuery.');
    }).finally(()=>{if(!controller.signal.aborted)setLoading(false);});
    return ()=>controller.abort();
  },[end,skipInternal]);
  const internal:VolumeRow[]=localRows(data,focus,drafts).map(row=>{
    const pub=patientPublic.find(r=>r.peer&&r.name===row.name);
    return pub?.sources?.length?pub:row;
  });
  const patients=usePublic?patientPublic:internal;
  const patientPair=patientMix(patients).jecMix;
  const eyes=unit?unit==='eyes':!!requested||!loading&&!patientPair&&(periods.pairedEyes||!city&&!patients.length);
  const {previous,current}=patientPeriods(eyes?periods.eyes:end);
  const rows:VolumeRow[]=eyes?publicRows(feed,focus,'eyes',periods.eyes):patients;
  const noun=eyes?'mata':'pasien';
  const available=rows.some(r=>r.peer&&r.previous!=null&&r.current!=null);
  const publicOnly=eyes||usePublic;
  const mix=patientMix(rows);
  const story=eyes?(!mix.paired?'Belum ada dua periode dengan angka per mata untuk area ini.':
    patientStory(mix,undefined,'mata yang dioperasi'))
    :patientStory(mix,usePublic?undefined:site);
  const manual=rows.some(r=>r.note==='Input manual');
  const editable=rows.filter(r=>!r.sources?.length&&!data.includes(r));
  const [editing,setEditing]=useState(false);

  const summary=(eyes?'Tindakan LASIK per mata, '+previous+' dan '+current+'. ':'')+(manual?'Sampel ini mencakup angka yang Anda masukkan. ':'')+story;
  const narrate=useEffectEvent(()=>read(summary));
  useEffect(()=>{if(!loading)narrate();},[loading,focus,site,eyes]);
  const largest=Math.max(1,...rows.flatMap(r=>[r.previous??0,r.current??0]));
  return <div className="bq-grid ls-patients">
    <section className="bq-chart">
      <div className="ls-choice">
        <nav aria-label="Satuan LASIK" className="ls-unit">
          <button aria-pressed={!eyes} onClick={()=>setUnit('patients')}>Pasien unik</button>
          <button aria-pressed={!!eyes} onClick={()=>setUnit('eyes')}>Tindakan per mata</button>
        </nav>
        <small>{eyes?'Publik · per mata':usePublic?'Publik · pasien unik':'Daily Tracking + sumber publik'}</small>
      </div>
      <div className="ls-choice">
        <strong>{eyes?(city?city.name:'Jaringan nasional')+' · LASIK per mata':city?'JEC dan pesaing di '+city.name:'Sebaran pasien antarfasilitas JEC'}</strong>
        <small><i className="ls-swatch old"/>{previous}　<i className="ls-swatch"/>{current}</small>
      </div>
      <div role="status">
        {loading?'Menghitung pasien unik per fasilitas…':publicOnly?'':error||(!data.length?'Tidak ada transaksi LASIK yang terlihat di Daily Tracking.':'')}
      </div>
      {!loading&&!!rows.length&&<>
        <div className="ls-choice ls-scope">
          <div>
            <strong>{mix.jecMix?'Porsi JEC dalam sampel':mix.peers?'Sampel pesaing':mix.paired?'Hanya JEC':'Data belum lengkap'}</strong>
            {mix.jecMix&&<b>　{fmt(mix.jecMix.before)}% → {fmt(mix.jecMix.after)}%</b>}
            <small>{mix.paired} dari {rows.length} penyedia punya data dua periode · {mix.peers} pesaing dalam perhitungan</small>
          </div>
          {city&&!publicOnly&&!!editable.length&&<button aria-expanded={editing} onClick={()=>setEditing(!editing)}>{editing?'Lihat grafik':'Isi data pembanding'}</button>}
        </div>
      {editing&&!publicOnly&&city&&<div className="ls-volume" key={city.name}>
        <strong>Masukkan jumlah pasien pembanding · {city.name}</strong>
        <p>Gunakan pasien unik per penyedia di kota ini untuk periode dan kategori LASIK yang sama. Kosongkan jika tidak diketahui. Masukkan 0 hanya jika terkonfirmasi. Angka manual berlaku selama tampilan ini terbuka.</p>
        <div className="ls-inputs"><span>Penyedia</span><small>{previous}</small><small>{current}</small>
          {editable.map(r=>{
            const key=city.name+'|'+r.name;
            const values=drafts[key]??['',''];
            return <div key={key}><span>{r.name}</span>{[previous,current].map((period,i)=>
              <input key={period} inputMode="numeric" maxLength={9} aria-label={r.name+' '+period} value={values[i]} placeholder="—"
                onChange={e=>{
                  const value=e.target.value;
                  if(/^\d{0,9}$/.test(value))setDrafts({...drafts,[key]:i?[values[0],value]:[value,values[1]]});
                }}/>)}</div>;
          })}
        </div>
      </div>}
        <div className="ls-volume-grid">
          <div className="ls-head"><span>Fasilitas</span><span>Jumlah {noun}</span><span>YoY</span><span>{mix.peers?'Porsi sampel':eyes?'Porsi':'Porsi cabang'}</span><span>Δ porsi</span></div>
          {mix.entries.map(r=><div key={r.name} className={site&&site===r.site?'ls-highlight':''}>
            <span><b>{r.name}</b><small>{r.note} {rows.find(row=>row.name===r.name)?.sources?.map(o=><a key={o.end} href={o.url} target="_blank" rel="noreferrer"
              title={o.verifiedAt?'Diperiksa '+clock(o.verifiedAt):'Laporan tahunan JEC · hlm. 10'}> {o.end.slice(0,4)} ↗</a>)}</small></span>
            <div className="ls-bars">{[r.previous,r.current].map((value,i)=>
              <div key={i} aria-label={(i?current:previous)+' · '+number(value)}>
                <span><i className={i?'':'old'} style={{width:100*(value??0)/largest+'%'}}/></span>
                <b>{number(value)}</b>
              </div>)}</div>
            <span>{r.current!=null&&r.previous!=null&&<small>{r.current>r.previous?'+':''}{number(r.current-r.previous)} {noun}</small>}{r.yoy==null?'—':<b className={tone(r.yoy)}>{sign(r.yoy)}%</b>}</span>
            <span>{r.mix?<><small>{fmt(r.mix.before)}%</small><b>{fmt(r.mix.after)}%</b></>:'—'}</span>
            <span>{r.delta==null?'—':<b className={tone(r.delta)}>{sign(r.delta)} pp</b>}</span>
          </div>)}
        </div>
        <small>{mix.shares?'Porsi dihitung dari total fasilitas yang sama di kedua periode.':'Porsi perlu dua fasilitas dengan total sampel positif pada kedua periode.'} Δ dalam poin persentase (pp). — berarti belum dapat dihitung.</small>
      </>}

      <div className="ls-choice"><small>{eyes?'Hanya angka operasi per mata dengan periode yang sama.':usePublic?'Pasien unik dari laporan publik.':'Daily Tracking · LASIK + XTRA LASIK · tanpa SMILE'}</small>
        {briefingDataEnabled()&&<button disabled={loading} onClick={reload}>Muat ulang</button>}</div>
    </section>
    <aside className="bq-focus">
      <small>CORA　/　{city?.name??'Jaringan JEC'}</small>
      <h3>{eyes?'Volume operasi per mata':mix.shares?'Perubahan porsi pasien':'Cakupan data pasien'}</h3>
      {!loading&&<><div>{summary}</div>{!!mix.paired&&<button onClick={()=>read(summary)}>Bacakan hasil</button>}</>}
      {!available&&<p>Belum ada data {noun} pesaing untuk dua periode yang sebanding. {city&&eyes?'Angka grup JEC tidak dialokasikan ke kota. ':''}</p>}
      {eyes&&!requested&&!unit&&<small>Otomatis memakai satuan per mata karena data pasien unik belum cukup untuk dibandingkan.</small>}
      {!eyes&&!city&&<button onClick={()=>setUnit('eyes')}>Lihat tindakan per mata JEC →</button>}
      <ScanStatus focus={focus} feed={feed}/>
      <p>Porsi sampel tidak menunjukkan pangsa pasar atau perpindahan pasien.</p>
      {!publicOnly&&<details><summary>Cara membaca data</summary>
        <p>Setiap ID pasien dengan transaksi LASIK dihitung sekali per fasilitas per periode. Orang yang berobat di dua tempat terhitung di keduanya. Ini mengukur transaksi tercatat, tanpa verifikasi tindakan selesai atau pembatalan.</p>
        <p>Data mengikuti izin Anda. Angka internal disembunyikan jika ada ID pasien kosong, tidak ada baris LASIK, atau transaksi fasilitas tidak mencakup setiap bulan. Cakupan bulanan belum menjamin semua hari lengkap.</p>
      </details>}
      <small><a href={annualReport} target="_blank" rel="noreferrer">Laporan JEC 2025 ↗</a> menghitung mata yang dioperasi. Angka itu tidak dipakai sebagai jumlah pasien.</small>
    </aside>
  </div>;
}
