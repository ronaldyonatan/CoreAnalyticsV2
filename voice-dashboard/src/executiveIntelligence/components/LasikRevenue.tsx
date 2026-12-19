import {briefingDataEnabled} from '../data/briefingData';
import {useEffect,useRef,useState} from 'react';
import {annualLasik,billions,cities,trend,undaan} from '../data/lasik';
import {fmt} from '../data/briefingPeers';
import {growth,type Filing} from '../data/idx';
import {loadBranchTotals,type BranchTotals} from '../data/lasikRevenue';

function Tracking({end,label,site}:{end:string;label:string;site?:string}){
  const [totals,setTotals]=useState<BranchTotals[]>([]);
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState('');
  const controller=useRef<AbortController|undefined>(undefined);
  useEffect(()=>()=>controller.current?.abort(),[]);
  async function load(){
    const request=new AbortController();
    controller.current=request;
    setBusy(true);setError('');setTotals([]);
    try{
      const data=await loadBranchTotals(end,request.signal);
      if(!data.length)setError('Tidak ada transaksi LASIK yang terlihat untuk kedua periode ini.');
      setTotals(data);
    }catch(e){
      if(request.signal.aborted)return;
      const code=e instanceof Error?e.message:'';
      setError(code==='access'?'Periksa sesi dan izin Data Studio.':code==='dataset'?
        'Perlu satu dataset DailyTrackingQuery tersimpan yang siap dan dapat Anda akses.':
        'Rincian belum dapat dimuat lengkap. Periksa kolom dan status DailyTrackingQuery.');
    }finally{if(!request.signal.aborted)setBusy(false);}
  }
  const price=(n?:number)=>n===undefined?'—':'Rp'+n.toLocaleString('id-ID');
  const matching=site?totals.filter(t=>t.name.toLowerCase().split(/[^a-z]+/).includes(site.toLowerCase())):totals;
  return <div className="ls-internal">
    <div className="ls-choice"><strong>JEC per fasilitas · internal</strong>
      <button onClick={load} disabled={busy}>{busy?'Memuat…':totals.length?'Muat ulang':'Muat dari Daily Tracking'}</button></div>
    <small>LASIK + XTRA LASIK, tanpa SMILE. Total pendapatan dalam rupiah mengikuti cakupan data tersimpan dan hak akses Anda. Periode bisa belum lengkap.</small>
    <div role="status">{error}</div>
    {!!totals.length && <>
      {site&&!matching.length&&<small>Nama {site} tidak ditemukan. Pilih Jaringan JEC untuk memeriksa nama fasilitas di dataset.</small>}
      {!!matching.length&&<table className="ls-totals"><thead><tr><th>Fasilitas</th><th>2025</th><th>{label}</th></tr></thead>
        <tbody>{matching.map(r=><tr key={r.name}>
          <th scope="row">{r.name}</th><td>{price(r.annual)}</td><td>{price(r.latest)}</td>
        </tr>)}</tbody>
      </table>}
      <small>— berarti tidak ada baris yang cocok. Angka operasional ini belum direkonsiliasi dengan laporan keuangan.</small>
    </>}
  </div>;
}

export function LasikRevenue({focus,site,filing,choose}:{focus:number;site?:string;filing?:Filing;choose:(s:string)=>void}){
  const city=cities[focus-1];
  const {pair,label,previous,url}=trend(filing);
  const reports=[{pair,label,previous,url},{pair:annualLasik,label:'FY 2025',previous:'FY 2024',url:annualLasik.url}];
  const hasUndaan=!city||city.peers.some(p=>p.name===undaan.name);
  const missing=city?.peers.filter(p=>p.name!==undaan.name).map(p=>p.name);
  return <>
    <div className="ls-choice">
      <strong>Grup JEC · sebelum honor dokter</strong><small>Perubahan tahunan</small>
    </div>
    <div className="ls-sales">{reports.map(r=>{
      const rate=r.pair&&growth(r.pair);
      const delta=r.pair?r.pair.current-r.pair.previous:0;
      return <section key={r.label}>
        <a href={r.url} target="_blank" rel="noreferrer">JECX · {r.label} ↗</a>
        {r.pair?<><div className="ls-choice"><strong>Rp{billions(r.pair.current)} <span>miliar</span></strong>
          {rate!=null&&<b className={rate<0?'loss':rate>0?'gain':'neutral'}>{rate>0?'+':''}{fmt(rate)}%</b>}</div>
          <small>{r.previous} · Rp{billions(r.pair.previous)} miliar</small>
          <small>Selisih　{delta<0?'−':delta>0?'+':''}Rp{billions(Math.abs(delta))} miliar</small></>:
          <p>Pos LASIK belum tersedia</p>}
      </section>;
    })}</div>
    <div className="ls-choice">
      <strong>{city?'Pendapatan di '+city.name:'Pendapatan per lokasi'}</strong>
      {city&&city.sites.length>1&&<nav aria-label="Pilih cabang JEC">{city.sites.map(s=>
        <button key={s} aria-pressed={site===s} onClick={()=>choose(s)}>JEC {s}</button>)}</nav>}
    </div>
    {hasUndaan&&<div className="ls-choice ls-clinic">
      <div><a href={undaan.url} target="_blank" rel="noreferrer">{undaan.name} ↗</a>
        <small>Surabaya · omzet klinik LASIK · 2025</small></div>
      <strong>Rp{fmt(undaan.value)} miliar</strong>
    </div>}
    <small>Pendapatan LASIK per lokasi belum tersedia di sumber publik yang ditinjau untuk {[site?'JEC '+site:'cabang JEC',...(missing??[])].join(', ')}.</small>
    {briefingDataEnabled()&&<Tracking key={filing?.end} end={filing?.end??'2026-09-30'} label={label} site={site}/>}
  </>;
}
