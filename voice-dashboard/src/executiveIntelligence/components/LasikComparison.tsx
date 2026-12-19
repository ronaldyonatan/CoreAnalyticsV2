import {southeastAsia,snecFees,snecAudit,jecInterim,reports,globalRows,globalLimit,globalStory,type WorldRegion,type SnecTopic} from '../data/lasikGlobal';
import {LasikPatients} from './LasikPatients';
import {LasikRevenue} from './LasikRevenue';
import {BranchPrices} from './BranchPrices';
import {money} from '../data/branchComparisons';
import {useState} from 'react';
import {fmt} from '../data/briefingPeers';
import type {Filing} from '../data/idx';
import {areas,cities,globalIndex,locations,providers,network,trend,sampleShare,lasikStory} from '../data/lasik';

function Link({title,url}:{title:string;url:string}){
  return <a href={url} target="_blank" rel="noreferrer">{title} ↗</a>;
}

function Rate({value}:{value:number}){
  return <b className={value<0?'loss':value>0?'gain':'neutral'}>{value>0?'+':''}{fmt(value)}%</b>;
}

function Volume({site,peers,previous,label}:{site:string;peers:typeof cities[number]['peers'];previous:string;label:string}){
  const [competitor,setCompetitor]=useState('Total pesaing');
  const [metric,setMetric]=useState('Tindakan');
  const [drafts,setDrafts]=useState<Record<string,string>>({});
  const revenue=metric==='Omzet';
  const names=['JEC '+site,competitor];
  const keys=names.flatMap(name=>[previous,label].map(p=>metric+'|'+name+'|'+p));
  const values=keys.map(key=>drafts[key]??'');
  const result=sampleShare(values);
  const delta=Number(values[1])-Number(values[3]);
  const unit=revenue?' juta rupiah':' mata';
  return <details className="ls-volume">
    <summary>Simulasi tindakan dan omzet · JEC {site}</summary>
    <div className="ls-choice">
      <nav aria-label="Metrik simulasi">{['Tindakan','Omzet'].map(m=>
        <button key={m} aria-pressed={metric===m} onClick={()=>setMetric(m)}>{m}</button>)}</nav>
      <label>Pembanding　<select aria-label="Pilih pesaing" value={competitor} onChange={e=>setCompetitor(e.target.value)}>
        {['Total pesaing',...peers.map(p=>p.name)].map(p=><option key={p}>{p}</option>)}
      </select></label>
    </div>
    <p>Simulasi LASIK · {revenue?'omzet dalam juta rupiah':'jumlah mata yang ditangani'}. Masukkan angka agregat pada periode dan metode yang sama. Isian dihapus saat berganti cabang atau meninggalkan tampilan.</p>
    <div className="ls-counts">
      <span/><small>{previous}</small><small>{label}</small><small>YoY</small>
      {names.map((group,i)=>{
        const [before,after]=values.slice(i*2,i*2+2);
        const change=Number(before)>0 && [before,after].every(x=>/^\d{1,9}$/.test(x))?100*(Number(after)/Number(before)-1):null;
        return <div key={group}>
          <span>{group}</span>
          {[previous,label].map((p,j)=>{
            const index=2*i+j;
            return <input key={p} aria-label={group+' '+p} value={values[index]} placeholder="—" inputMode="numeric" maxLength={9}
              onChange={e=>setDrafts({...drafts,[keys[index]]:e.target.value})}/>;
          })}
          {change===null?<span>—</span>:<Rate value={change}/>}
        </div>;
      })}
    </div>
    <div role="status">{result?<><strong>Porsi JEC dalam sampel　{fmt(result.prior)}% → {fmt(result.current)}%　({result.delta>0?'+':''}{fmt(result.delta)} poin persentase)</strong>
      <p>{label} · JEC {site} {delta===0?'setara':money(Math.abs(delta))+unit+(delta>0?' di atas':' di bawah')} {competitor}. {result.opposite?metric+' JEC turun saat pesaing naik. ':''}Angka ini belum membuktikan perpindahan pasien.</p></>:
      'Lengkapi empat angka bulat. Total tiap periode harus lebih dari nol.'}</div>
  </details>;
}

type Mode='prices'|'revenue'|'patients'|'eyes';
type ComparisonProps={
  focus:number;snecTopic?:SnecTopic;continent?:WorldRegion;branch?:string;filing?:Filing;revenue?:boolean;patients?:boolean;eyes?:boolean;
  select:(index:number,site:string|undefined,mode:Mode,continent?:WorldRegion)=>void;read:(text:string)=>void;
};
export function LasikComparison({focus,continent,snecTopic,branch,filing,select:open,revenue=false,patients=false,eyes=false,read}:ComparisonProps){
  const mode:Mode=eyes?'eyes':patients?'patients':revenue?'revenue':'prices';
  const select=(i:number,s?:string)=>open(i,s,i===globalIndex&&patients?'prices':mode);
  const city=cities[focus-1],global=focus===globalIndex;
  const site=branch && city?.sites.includes(branch)?branch:city?.sites[0];
  const {label,previous,pair,url,rate,bridge}=trend(filing);
  if(global)return <div className="bq-peers ls-panel">
    <div className="bq-summary ls-world-heading">
      <div><small>LASIK　/　GLOBAL · 2026 VS 2025</small><h2>Tren pendapatan JEC dan penyedia layanan refraktif</h2></div>
      <select aria-label="Cakupan LASIK" value={focus} onChange={event=>select(Number(event.target.value))}>
        {areas.map((area,i)=><option key={area} value={i}>{area}</option>)}
      </select>
    </div>
    <WorldComparison snecTopic={snecTopic} continent={continent} revenue={revenue} select={region=>open(globalIndex,undefined,mode,region)}/>
  </div>;
  const title=patients?'Volume LASIK dan pertumbuhan tahunan':revenue?(city?'LASIK di '+city.name+' · JEC '+site:'Pendapatan LASIK JEC dan pembanding lokal'):
    city?'JEC '+site+' dan pesaing di '+city.name:
    'Apakah pesaing mengambil pasien LASIK JEC?';
  return <div className="bq-peers ls-panel">
    <div className="ls-choice"><nav aria-label="Cakupan LASIK">{areas.map((area,i)=><button key={area} aria-pressed={i===focus} onClick={()=>select(i)}>{area}</button>)}</nav>
      <nav aria-label="Informasi LASIK" className="ls-mode">
        <button aria-pressed={mode==='prices'} onClick={()=>open(focus,branch,'prices',continent)}>{city?'Tarif 2 mata':'Persaingan'}</button>
        <button aria-pressed={revenue} onClick={()=>open(focus,branch,'revenue',continent)}>Pendapatan LASIK</button>
        <button aria-pressed={patients} onClick={()=>open(focus,branch,'patients')}>Volume LASIK</button>
      </nav>
    </div>
    <div className="bq-summary"><div><small>LASIK　/　{patients?'PASIEN UNIK ATAU TINDAKAN PER MATA':city?(revenue?'LAPORAN GRUP DAN DATA LOKAL':'PENYEDIA DI KOTA YANG SAMA'):'INDONESIA · '+locations+' LOKASI JEC · '+cities.length+' KOTA'}</small>
      <h2>{title}</h2></div></div>
    {patients?<LasikPatients eyes={eyes} key={[filing?.end,focus,eyes].join("|")} focus={focus} site={branch} end={filing?.end??'2026-09-30'} read={read}/>:<div className="bq-grid">
      <section className="bq-chart">
        {revenue ? <LasikRevenue focus={focus} site={site} filing={filing} choose={s=>select(focus,s)}/> : city ? <>
          <Volume key={site} site={site} peers={city.peers} previous={previous} label={label}/>
          <BranchPrices city={city} site={site} choose={s=>select(focus,s)}/>
        </> : <>
          <div className="ls-metrics">
            <div><small>LASIK JEC · {label} vs {previous}</small>
              <strong>{rate===null?'Pertumbuhan belum tersedia':<Rate value={rate}/>}</strong>
              <small>{pair?'Rp'+fmt(pair.previous)+' → Rp'+fmt(pair.current)+' miliar':'Pos LASIK belum tersedia'}</small></div>
            {bridge&&<><div><small>Jan–Jun 2026 · YoY</small><strong><Rate value={jecInterim.rate}/></strong><small>{fmt(bridge.share)}% dari penurunan 9 bulan</small></div>
              <div><small>Jul–Sep 2026 · YoY</small><strong><Rate value={bridge.q3}/></strong><small>9 bulan dikurangi 6 bulan</small></div></>}
          </div>
          <small>Pendapatan sebelum honor dokter · <Link title={'JECX '+label} url={url}/>{bridge&&<>　<Link title="JECX 6M 2026" url={jecInterim.url}/></>}</small>
          <div className="ls-locations">
            <small>Pilih kota　/　<Link title="Lokasi JEC" url={network}/>　·　{providers} penyedia lain teridentifikasi</small>
            {cities.map((c,i)=><button key={c.name} onClick={()=>select(i+1)}>
              <span><b>{c.name}</b><small>JEC {c.sites.join(' · ')}</small></span>
              <span>{c.peers.map(p=>p.name).join(' · ')}</span><b className="neutral">↗</b>
            </button>)}
          </div>
          <small>Setiap penyedia dihitung sekali meski hadir di beberapa kota. Daftar ini hanya mencakup lokasi yang teridentifikasi dari sumber publik.</small>
        </>}
      </section>
      <aside className="bq-focus"><small>CORA　/　{areas[focus]}</small>
        <h3>{revenue?'Grup dan cabang berbeda cakupan':'Perpindahan pasien belum terbukti'}</h3>
        <div>{lasikStory(focus,filing,site,revenue)}</div>
        {city&&!revenue&&<p>Laporan publik JEC belum merinci omzet dan tindakan LASIK per cabang. Tarif saja belum menunjukkan jumlah pasien.</p>}
        {!focus&&<button onClick={()=>select(globalIndex)}>Bandingkan secara global →</button>}
        <small>Pembanding dikurasi 18 Des 2026. Angka jaringan JEC mengikuti laporan yang tersedia di briefing.</small>
      </aside>
    </div>}
  </div>;
}

function WorldComparison({continent,revenue,select,snecTopic}:{
  continent?:WorldRegion;revenue:boolean;select:(c?:WorldRegion)=>void;snecTopic?:SnecTopic;
}){
  const report=continent&&continent!==southeastAsia?reports[continent]:undefined;
  const singapore=continent===southeastAsia;
  return <div className="bq-grid ls-world">
    <section className="bq-chart ls-trends" aria-label="Pertumbuhan pendapatan tahunan">
      <div className="ls-world-bars">
        <div className="ls-world-row ls-scale" aria-hidden="true">
          <span>Wilayah</span><span>Penyedia · Periode</span><strong>Pendapatan 2026</strong>
          <span className="ls-ticks"><span>−{globalLimit}%</span><span>0</span><span>+{globalLimit}%</span></span>
          <b>YoY</b>
        </div>
        {globalRows.map(item=>{
          const width=50*Math.abs(item.rate)/globalLimit;
          const selected=item.region===continent;
          return <div key={item.name} className="ls-world-row" data-region={item.region} data-focus={selected}>
            <span className="ls-region">{item.area}</span>
            <div>
              <button className="ls-provider" aria-pressed={selected}
                onClick={()=>select(selected?undefined:item.region)}>{item.name}</button>
              <a href={item.url} target="_blank" rel="noreferrer" aria-label={'Sumber '+item.name} title={reports[item.region].source}> ↗</a>
              <small>{item.months} · {item.business}</small>
            </div>
            <strong>{item.amount}</strong>
            <span className="bq-track" aria-hidden="true"><i className={item.rate<0?'loss':'gain'}
              style={{left:(item.rate<0?50-width:50)+'%',width:width+'%'}}/></span>
            <Rate value={item.rate}/>
          </div>;
        })}
      </div>
      <footer className="ls-disclosure">
        <b>Sumber dan batasan data</b>
        <small>Laporan penyedia ↗ · Ditinjau 18 Des 2026. Pertumbuhan dihitung dalam mata uang laporan terhadap bulan yang sama pada 2025.</small>
        <small>Periode dan layanan berbeda. Aier mencakup grup lintas negara. Grafik tidak mengukur pangsa pasar atau perpindahan pasien.</small>
      </footer>
    </section>
    <aside className="bq-focus">
      <small>CORA　/　{continent??'Global'}</small>
      <h3>{singapore?'Singapore National Eye Centre':report?.title??'Pendapatan LASIK JEC turun, layanan refraktif lain tumbuh'}</h3>
      <div>{globalStory(continent,revenue,snecTopic)}</div>
      {report&&<Link title={report.source} url={report.rows[0].url}/>}
      {singapore?<SingaporeReference auditFirst={snecTopic==='audit'}/>:<div className="ls-snec-summary">
        <button className="ls-provider" onClick={()=>select(southeastAsia)}>Asia Tenggara · SNEC, Singapura →</button>
        <small>Tarif LASIK Bladeless mulai S${sgd.format(snecFees[0].consultant)} per mata. Tarif dan audit 2014 disajikan terpisah dari pertumbuhan pendapatan.</small>
      </div>}
    </aside>
  </div>;
}

const sgd=new Intl.NumberFormat('id-ID',{minimumFractionDigits:2,maximumFractionDigits:2});
function SingaporeReference({auditFirst}:{auditFirst:boolean}){
  const audit=<section className="ls-audit">
    <div><strong>Audit LASIK {snecAudit.year}</strong><small>Data historis · <Link title="Audit & Research SNEC" url={snecAudit.url}/></small></div>
    <div><strong>{snecAudit.patients}</strong><small>Pasien</small></div>
    <div><strong>{snecAudit.eyes.toLocaleString('id-ID')}</strong><small>Mata yang dioperasi</small></div>
  </section>;
  return <section className="ls-singapore">
    {auditFirst&&audit}
    <div>
      <h3>Tarif operasi per mata</h3>
      <small>24 Agustus 2026 · Dolar Singapura · Termasuk GST 9%</small>
      <table>
        <thead><tr><th scope="col">Prosedur</th><th scope="col">Named Consultant</th><th scope="col">Named Senior Consultant</th></tr></thead>
        <tbody>{snecFees.map(row=><tr key={row.name}>
          <th scope="row"><Link title={row.name} url={row.url}/></th>
          <td>S${sgd.format(row.consultant)}</td><td>S${sgd.format(row.senior)}</td>
        </tr>)}</tbody>
      </table>
    </div>
    {!auditFirst&&audit}
    <footer className="ls-disclosure">
      <b>Sumber dan batasan data</b>
      <small>Situs resmi SNEC · Ditinjau 18 Desember 2026. Tautan pada tiap prosedur dan audit membuka sumber asli.</small>
      <small>Tarif untuk warga Singapura, penduduk tetap, dan pemegang Work Permit. Kategori lain dikenai biaya tambahan. Konsultasi awal dan pemeriksaan kelayakan tercantum terpisah.</small>
      <small>Audit 2014 tidak digunakan untuk memperkirakan volume atau pendapatan saat ini.</small>
    </footer>
  </section>;
}
