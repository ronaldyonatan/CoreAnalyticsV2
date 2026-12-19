import { eyes, eyeSources, fmt, hospitals, indicators, peerStory, type Indicator, type PeerSelection } from '../data/briefingPeers';

type Props={lasik:()=>void; result:PeerSelection; detail:()=>void; select:(choice:PeerSelection,title:string)=>void};
function Source({href,label}:{href:string;label:string}){
  return <a target="_blank" rel="noreferrer" href={href}>{label} ↗</a>;
}
const pct=(v:number)=>fmt(v)+'%';
export function PeerComparison({result,select,detail,lasik}:Props){
  const {key,focus,metric='salesGrowth'}=result;
  const j=hospitals[0], p=hospitals[focus];
  const eye=eyes[focus];
  const high=Math.max(...hospitals.map(h=>Math.abs(h[metric])));
  const delta=j[metric]-p[metric];
  const story=peerStory(result);
  const title=focus ? 'JEC '+(delta<0?'di bawah ':'di atas ')+p.name+' sebesar '+fmt(Math.abs(delta))+' poin persentase.' :
    metric==='adminGrowth'?'Beban administrasi JEC tumbuh lebih cepat dari pendapatannya.':
    metric==='margin'?'Margin JEC paling dekat dengan Hermina.':
    metric==='profitGrowth'?'Laba JEC dan Hermina turun, sementara dua grup lain tumbuh.':
      'Pendapatan JEC tumbuh paling lambat di antara empat grup ini.';
  return <div className="bq-peers">
    <nav aria-label="Kelompok pembanding">
      <button aria-pressed={key==='hospitals'} onClick={()=>select({key:'hospitals',focus:0},'Perbandingan grup rumah sakit')}>Grup rumah sakit</button>
      <button aria-pressed={key==='eyes'} onClick={()=>select({key:'eyes',focus:0},'Perbandingan layanan mata')}>RS & klinik mata</button>
      <button onClick={lasik}>Pesaing LASIK</button>
    </nav>
    {key==='hospitals' ? <>
      <div className="bq-summary"><div><small>JAN–SEP 2026 · DIBANDING JAN–SEP 2025　/　{indicators[metric]}</small><h2>{title}</h2></div></div>
      <div className="bq-grid">
        <section className="bq-chart">
          <nav aria-label="Indikator">{(Object.keys(indicators) as Indicator[]).map((m,i)=>
            <button key={m} aria-pressed={m===metric} onClick={()=>select({...result,metric:m},indicators[m])}>{['Pendapatan','Laba induk','Margin','Beban administrasi'][i]}</button>)}</nav>
          <div className="peer-line"><small>Grup</small><small>9M 2025</small><small>9M 2026</small><small>{metric==='margin'?'Margin 2026':'Pertumbuhan YoY'}</small><small>%</small></div>
          {hospitals.map((h,i)=>{
            const pair=metric==='margin'?null:metric==='salesGrowth'?h.revenue:metric==='profitGrowth'?h.profit:h.admin;
            const score=h[metric], width=Math.abs(score)*50/high;
            const tone=metric==='adminGrowth'?'neutral':score<0?'loss':'gain';
            return <button key={h.ticker} className="peer-line" aria-pressed={focus===i}
              onClick={()=>select({key,focus:i,metric},i?'JEC dan '+h.name:'Semua grup')}>
              <strong>{h.name}</strong><span>{pair?fmt(pair.previous):pct(h.priorMargin)}</span><span>{pair?fmt(pair.current):pct(h.margin)}</span>
              <span className="bq-track"><i className={tone} style={{left:(score<0?50-width:50)+'%',width:width+'%'}}/></span>
              <b className={tone}>{pct(score)}</b>
            </button>;
          })}
          <small>{metric==='margin'?'Margin = laba pemilik induk ÷ pendapatan.':'Nilai dalam Rp miliar. Persentase dihitung sebelum pembulatan.'} Pilih grup untuk membandingkannya dengan JEC.</small>
          <div className="peer-sources">{hospitals.map(h=><Source key={h.ticker} label={h.ticker} href={h.url}/>)}</div>
        </section>
        <aside className="bq-focus"><small>CORA　/　{focus?p.name:'Empat grup'}</small>
          <div>{story}</div>
          <button onClick={detail}>Buka rincian {metric==='salesGrowth'?'pendapatan':'laba bersih'} JEC →</button>
        </aside>
      </div>
    </> : <>
      <div className="bq-summary"><div><small>{eye.name} · {eye.period}　/　DATA TERPISAH DARI 9M 2026</small><h2>{eye.title}</h2></div></div>
      <div className="bq-grid">
        <section className="bq-chart">
          <nav aria-label="Penyedia layanan mata">{eyes.map((item,i)=>
            <button key={item.name} aria-pressed={i===focus} onClick={()=>select({key,focus:i},'JEC dan '+item.name)}>{item.name}</button>)}</nav>
          {eye.rows ? <>
            <small>Rp miliar · Cakupan pendapatan berbeda</small>
            {eye.rows.map(r=><div key={r.label} className="eye-pair">
              <strong>{r.label}</strong>
              {[[j.name,r.jec],[eye.name,r.peer]].map(([name,amount])=>
                <div key={name}><span>{name}</span><span><i style={{width:100*Number(amount)/Math.max(r.jec,r.peer)+'%'}}/></span><b>{fmt(Number(amount))}</b></div>)}
            </div>)}
            {focus===1 && <strong>Pertumbuhan 2024　 JEC +7,6%　·　Cicendo +11,5%</strong>}
            <p>{eye.limit}</p>
          </> : <div className="eye-pair">
            <h3>{eye.name}</h3><p>{focus===2?'4 lokasi yang disebut dalam profil resmi':'Lebih dari 100 dokter mata menurut profil resmi'}</p>
            <p>Belum tersedia angka pendapatan, pertumbuhan, dan laba yang dapat dibandingkan untuk periode briefing.</p>
          </div>}
          <div className="peer-sources"><Source label={eye.source} href={eye.url}/>
            {eye.rows && <Source label="Prospektus JECX" href={eyeSources.prospectus}/>}
            {focus===0 && <Source label="LASIK JEC · Stockbit" href={eyeSources.lasik}/>}</div>
        </section>
        <aside className="bq-focus"><small>CORA　/　LAYANAN MATA</small><div>{story}</div></aside>
      </div>
    </>}
  </div>;
}
