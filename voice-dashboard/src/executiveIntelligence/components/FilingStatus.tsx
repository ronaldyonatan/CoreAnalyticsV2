import {briefingDataEnabled} from '../data/briefingData';
import {useEffect,useRef,useState} from 'react';
import {codes,readFeed,period,growth,type Feed,type Panel} from '../data/idx';
import {fmt} from '../data/briefingPeers';
import './filing-status.css';

export function useFilings(locked:boolean){
  const enabled=briefingDataEnabled();
  const [feed,setFeed]=useState<Feed>();
  const [offline,setOffline]=useState(false);
  useEffect(()=>{
    if(locked || !enabled)return;
    const controller=new AbortController();
    async function refresh(){
      try {
        const res=await fetch('/briefing-data/idx.json',{cache:'no-store',signal:AbortSignal.any([controller.signal,AbortSignal.timeout(4500)])});
        if(!res.ok)throw Error();
        const next=readFeed(await res.json());
        if(!controller.signal.aborted){
          setFeed(old=>old?.checkedAt===next.checkedAt?old:next);
          setOffline(false);
        }
      } catch {if(!controller.signal.aborted)setOffline(true);}
    }
    void refresh();
    const timer=setInterval(refresh,60000);
    return ()=>{controller.abort();clearInterval(timer)};
  },[locked,enabled]);
  return {feed,offline,enabled,loading:enabled&&!feed&&!offline};
}

const time=(s:string)=>new Date(s).toLocaleString('id-ID',{dateStyle:'medium',timeStyle:'short',timeZone:'Asia/Jakarta'})+' WIB';
export function FilingStatus({feed,offline}:{feed?:Feed;offline:boolean}){
  const dialog=useRef<HTMLDialogElement>(null);
  const late=feed && Date.now()>Date.parse(feed.nextCheck)+10*60*1000;
  const warnings=feed && codes.some(code=>feed.checks[code]!=='current');
  return <>
    <button onClick={()=>dialog.current?.showModal()}>ⓘ BEI · {offline||!feed?'Cadangan':late?'Terlambat':warnings?'Cek status':'Tersinkron'}</button>
    <dialog className="idx-dialog" ref={dialog}>
      <header><strong>Laporan publik BEI</strong><button onClick={()=>dialog.current?.close()}>Tutup</button></header>
      {feed && <p>Pemeriksaan terakhir {time(feed.checkedAt)} · Berikutnya {time(feed.nextCheck)}</p>}
      {(!feed||offline||late) && <p>Sinkronisasi belum terkonfirmasi. Menggunakan data terakhir yang tersedia.</p>}
      <div className="idx-scroll"><table><thead><tr><th>Emiten</th><th>Periode</th><th>Pendapatan</th><th>Laba induk</th><th>Status</th></tr></thead>
        <tbody>{codes.map(code=>{
          const r=feed?.reports[code];
          return <tr key={code}><td>{r?<a href={r.url} target="_blank" rel="noreferrer">{code} ↗</a>:code}</td>
            <td>{r?period(r):'—'}</td><td>{r?fmt(r.values.revenue.current):'—'}</td><td>{r?fmt(r.values.profit.current):'—'}</td>
            <td>{!feed?'Cadangan':feed.checks[code]==='error'?'Periksa sumber':feed.checks[code]==='pending'?'Menunggu laporan':'Tervalidasi'}</td></tr>
        })}</tbody></table></div>
      <p>Rp miliar · Tautan emiten mengunduh arsip XBRL resmi. Angka mengikuti periode masing-masing. Grafik perbandingan hanya memakai periode yang sama dengan JEC.</p>
      <p>Data khusus Undaan, Cicendo, KMN, dan SMEC bersumber dari publikasi terpisah dan tidak diperbarui oleh sinkronisasi BEI.</p>
      <p>Data dikunci selama presentasi dan tanya jawab. Buka kembali briefing untuk memuat hasil terbaru.</p>
    </dialog>
  </>;
}

export function FilingPanel({panel}:{panel:Panel}){
  const {rows,story,previous,current,links,focus,title,note}=panel;
  return <article className="idx-panel">
    <div><small>BEI　/　{previous} → {current}</small><h2>{title}</h2><p>{story}</p>
      <p><small>{note}</small></p>
      {links.map(r=><a key={r.ticker} href={r.url} target="_blank" rel="noreferrer">{r.ticker} ↗　</a>)}
    </div>
    {!!rows.length && <div className="idx-scroll">
      <table><thead><tr><th>Rp miliar</th><th>{previous}</th><th>{current}</th><th>Perubahan</th></tr></thead>
        <tbody>{rows.map(({label,key,pair},i)=>{
          const margin=key==='margin', scale=Math.max(.001,Math.abs(pair.current),Math.abs(pair.previous));
          const diff=margin?pair.current-pair.previous:growth(pair);
          return <tr key={label} className={i===focus?'idx-highlight':''}>
            <td>{label}{key==='equity' && title==='Ringkasan eksekutif'?' *':''}</td>
            {[pair.previous,pair.current].map((n,k)=><td key={k}>{fmt(n)}{margin?'%':''}
              <i style={{width:100*Math.abs(n)/scale+'%'}}/></td>)}
            <td>{diff===null?'—':(diff>0?'+':'')+fmt(diff)+(margin?' pp':'%')}</td>
          </tr>
        })}</tbody></table>
      <small>pp = poin persentase · — = basis nol atau negatif</small>
    </div>}
  </article>;
}
